import {createServer} from 'node:http';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readConfig} from './config.mjs';
import {acquireDataLock} from './data-lock.mjs';
import {StateStore} from './state.mjs';
import {buildServer} from './server.mjs';
import {buildAdmin} from './admin.mjs';
import {MusicRelay} from './music-relay.mjs';
import {PrinterRelay} from './printer-relay.mjs';
import {createBambuCloud} from './bambu-cloud.mjs';
import {VOICE_INPUT_TIMEOUT_MS,guardRequestBodyDeadline} from './voice-input.mjs';
import {attachRaspberryTransport} from './raspberry-transport.mjs';

const send = (res, status, value) => {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {'Content-Type': 'application/json', 'Content-Length': body.length,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}).end(body);
};
async function readJSON(req, limit) {
  const parts = []; let size = 0;
  for await (const p of req) { size += p.length; if (size > limit) throw Error('body_limit'); parts.push(p); }
  return JSON.parse(Buffer.concat(parts));
}
export function deviceDiagnostics(status) {
  if (!status) return null;
  const out = {scope: 'latest_device_status_not_correlated_with_server_sample'};
  for (const key of ['receivedAt','build','volume_percent','uptime','turns','replies','trigger','state',
    'stream_first_ms','stream_headers_ms','stream_first_wire_ms','stream_end_ms','stream_underruns','end_reason'])
    if (status[key] !== undefined) out[key] = status[key];
  return out;
}
function validateCredentials(config) {
  const values = [config.token, config.adminToken, config.printerRelayToken, config.musicRelayToken, config.raspberryToken].filter(Boolean);
  if (!config.token || config.token.length < 24 || new Set(values).size !== values.length)
    throw Error('distinct_device_and_optional_service_credentials_required');
  if (config.adminToken && config.adminToken.length < 32) throw Error('admin_credential_too_short');
  if (config.printerRelayToken && config.printerRelayToken.length < 24) throw Error('printer_credential_too_short');
  if (config.musicRelayToken && config.musicRelayToken.length < 32) throw Error('music_credential_too_short');
  if (!!config.raspberryToken !== !!config.raspberryProfileId || config.raspberryToken && (config.raspberryToken.length < 32 || !/^[a-zA-Z0-9_-]{1,64}$/.test(config.raspberryProfileId))) throw Error('explicit_raspberry_binding_required');
  if(config.raspberryMusicPlayerId&&(!config.raspberryToken||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(config.raspberryMusicPlayerId)))throw Error('invalid_raspberry_music_binding');
  if (config.bodyRelayToken) throw Error('physical_body_not_enabled_in_independent_mode');
}

// The head contract remains independent; an optional, explicitly bound Pi has
// its own runtime. No BLE scanner, body controller or handoff is constructed.
export function buildIndependentServer(config, injected = {}) {
  validateCredentials(config);
  const store = new StateStore(config.dataDir);
  let cloud=null,raspberry=null;
  const printer = config.printerRelayToken ? new PrinterRelay(store, {token: config.printerRelayToken, clock: injected.clock}) : null;
  const runtime = buildServer(config, {...injected, bodyConversation: undefined, store,
    integrationsOptions: {...injected.integrationsOptions,
      ...(printer ? {printerSource: () => {if(cloud?.status().requiresAuthorization)throw Error('O acesso Bambu precisa ser conectado novamente.');return printer.read();}} : {})}});
  if(printer)printer.watchConfig=()=>runtime.aia.integrations.reload().printer;
  cloud=createBambuCloud(config.bambuCloudAccount,printer,injected.bambuCloudOptions);
  const music = config.musicRelayToken ? new MusicRelay(runtime.aia.integrations,{token:config.musicRelayToken,clock:injected.clock}) : null;
  const admin = buildAdmin({...config, releaseVersion: 'independent-v14'}, store, {busy: () => runtime.aia.busy()||!!raspberry?.busy(),
    metrics: () => [{session: 'independent', timing: runtime.aia.metrics.timing || null, turns: runtime.aia.metrics.turns, device: deviceDiagnostics(runtime.aia.device())}],
    fetcher: injected.adminFetcher || fetch, clock: injected.clock, integrations:runtime.aia.integrations, musicStatus:()=>music?.status()||{configured:false},printerStatus:()=>cloud.status()});
  const server = createServer(async (req, res) => {
    if (!(req.method==='POST'&&['/v1/voice','/v1/voice-stream'].includes(req.url)))
      guardRequestBodyDeadline(req,res);
    try {
      if (req.url.startsWith('/v2/raspberry/') && raspberry) {await raspberry.handle(req,res);return;}
      if (['/v2/peripherals/music/poll','/v2/peripherals/music/ack'].includes(req.url)) {
        if (req.headers.origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin)) return send(res,403,{error:'origin_denied'});
        if (!music?.authorized(req.headers.authorization)) return send(res,401,{error:'unauthorized'});
        if (req.method!=='POST'||req.headers['content-type']!=='application/json') return send(res,415,{error:'json_required'});
        if (store.fault) return send(res,503,{error:'storage_unavailable'});
        try {const input=await readJSON(req,4096);return send(res,200,req.url.endsWith('/poll')?music.poll(input):music.ack(input));}catch{return send(res,400,{error:'music_request_rejected'});}
      }
      if (req.headers.origin) return send(res, 403, {error: 'origin_denied'});
      if (req.url.startsWith('/v2/admin/')) return await admin.handle(req, res);
      if (req.url === '/health' && req.method === 'GET') return send(res, store.fault ? 503 : 200, {ok: !store.fault});
      if (req.url === '/v2/peripherals/printer') {
        if(config.bambuCloudAccount)return send(res,409,{error:'cloud_observer_owns_printer'});
        if (!printer?.authorized(req.headers.authorization)) return send(res, 401, {error: 'unauthorized'});
        if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return send(res, 415, {error: 'json_required'});
        if (store.fault) return send(res, 503, {error: 'storage_unavailable'});
        try { return send(res, 200, printer.accept(await readJSON(req, 4096))); }
        catch { return send(res, 409, {error: 'printer_report_rejected'}); }
      }
      if (req.url.startsWith('/v2/')) return send(res, 404, {error: 'independent_mode'});
      // A storage failure must not allow a later model/tool request to proceed.
      if (store.fault && req.method === 'POST' && req.url !== '/v1/device/interrupt')
        return send(res, 503, {error: 'storage_unavailable'});
      // Forward the original IncomingMessage: HTTP framing/version and v11's
      // X-AIA-Connection negotiation remain intact on the public connection.
      runtime.emit('request', req, res);
    } catch {
      if (res.headersSent) res.destroy(); else send(res, 500, {error: 'internal_error'});
    }
  });
  if(config.raspberryToken){
    const piConfig={...config,token:config.raspberryToken};
    const piRuntime=buildServer(piConfig,{...injected,...injected.raspberryOptions,maintenance:false,bodyConversation:undefined,store,
      integrationsOptions:{...injected.integrationsOptions,...injected.raspberryOptions?.integrationsOptions,
        ...(printer?{printerSource:()=>{if(cloud?.status().requiresAuthorization)throw Error('O acesso Bambu precisa ser conectado novamente.');return printer.read();}}:{})}});
    // Reuse the same relay, but the Pi must confirm its own player's live lease
    // before issuing a command. Email selection and Companion remain separate.
    piRuntime.raspberryConfig=piConfig;
    raspberry=attachRaspberryTransport(server,{token:config.raspberryToken,profileId:config.raspberryProfileId,musicPlayerId:config.raspberryMusicPlayerId||null},piRuntime,{...injected.raspberryTransportOptions,musicRelay:music,music:runtime.aia.integrations.music.bind(runtime.aia.integrations)});
  }
  server.keepAliveTimeout = 35000;
  // This is the public HTTP parser. The forwarded runtime's Server timeout
  // does not apply to sockets accepted here. Keep the same bounded voice
  // upload ceiling; runtime readBody applies the voice deadline and the guard
  // above preserves15s for other body readers, including admin/peripherals.
  server.requestTimeout = VOICE_INPUT_TIMEOUT_MS;
  server.headersTimeout = 10000;
  server.on('listening',()=>{void cloud.start();});
  server.on('close', () => { cloud.stop(); runtime.aia.cancelTransport(); runtime.emit('close'); });
  server.aia = raspberry?{...runtime.aia,busy:()=>runtime.aia.busy()||raspberry.busy(),cancelTransport(){runtime.aia.cancelTransport();raspberry.close();}}:runtime.aia;
  server.independent = {store, admin, printer, music, cloud, raspberry, head:runtime.aia, bluetooth: false, handoff: false, physicalBody: false};
  return server;
}

export function configuredIndependent(env = process.env) {
  if (!env.C3_DATA_DIR || !isAbsolute(env.C3_DATA_DIR)) throw Error('persistent_data_required');
  for (const key of ['AIA_FLEET_HEAD_TOKEN', 'AIA_FLEET_PI_TOKEN', 'AIA_BODY_RELAY_TOKEN', 'AIA_PI_BLE_KEY'])
    if (env[key]) throw Error('coordinated_mode_configuration_not_supported');
  const config = readConfig({...env, C3_PORT: env.C3_PORT || env.PORT || '8787', C3_HOST: env.C3_HOST || '0.0.0.0'});
  config.adminToken = env.AIA_ADMIN_TOKEN;
  config.printerRelayToken = env.AIA_PRINTER_RELAY_TOKEN;
  config.musicRelayToken = env.AIA_MUSIC_RELAY_TOKEN;
  config.bambuCloudAccount = env.AIA_BAMBU_CLOUD_ACCOUNT;
  config.raspberryToken = env.AIA_RASPBERRY_TOKEN;
  config.raspberryProfileId = env.AIA_RASPBERRY_PROFILE_ID;
  config.raspberryMusicPlayerId = env.AIA_RASPBERRY_MUSIC_PLAYER_ID;
  validateCredentials(config);
  const lock = acquireDataLock(config.dataDir);
  let server, stopping;
  try { server = buildIndependentServer(config); } catch (e) { lock.release(); throw e; }
  const shutdown = () => {
    if (stopping) return stopping;
    server.aia.cancelTransport();
    stopping = new Promise(resolve => {
      server.close(() => { lock.release(); resolve(); }); server.closeAllConnections();
    });
    return stopping;
  };
  return {server, config, shutdown};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {server, config, shutdown} = configuredIndependent();
    server.listen(config.port, config.host, () => console.log('AIA: conversa independente pronta; Bluetooth e corpo desativados.'));
    process.once('SIGINT', () => void shutdown()); process.once('SIGTERM', () => void shutdown());
    server.on('error', () => { void shutdown(); console.error('Não foi possível iniciar a central independente.'); process.exitCode = 1; });
  } catch { console.error('Confira o armazenamento e a configuração privada da central independente.'); process.exitCode = 1; }
}

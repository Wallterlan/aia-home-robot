"""Rotate only the MPI5008 output and its ADS7846 touchscreen, preserving settings."""
import fcntl, json, os, pathlib, signal, struct, subprocess, sys, xml.etree.ElementTree as ET

# Measured on this MPI5008/ADS7846 with five physical targets (2026-11-25).
# This compositor already applies output rotation to absolute pointer input.
# Keep the sensor calibration independent from portrait/landscape to avoid
# applying that rotation twice. Measurement evidence: reports/TOUCH-FIT.json.
TOUCH_CALIBRATION = '0.97401597 0.00555882 0.00332662 0.00985414 0.99925006 -0.02155405'
TOUCH_MEASURED_RANGES = ((200, 3900), (200, 3900))

def touch_ranges():
    devices = [p for p in pathlib.Path('/sys/class/input').glob('event*')
               if (p / 'device/name').exists()
               and (p / 'device/name').read_text().strip() == 'ADS7846 Touchscreen']
    if len(devices) != 1:
        raise RuntimeError('Sensor de toque ausente ou ambíguo')
    fd = os.open('/dev/input/' + devices[0].name, os.O_RDONLY | os.O_NONBLOCK)
    try:
        ranges = []
        for axis in (0, 1):
            data = bytearray(24)
            fcntl.ioctl(fd, (2 << 30) | (24 << 16) | (ord('E') << 8) | (0x40 + axis), data, True)
            ranges.append(struct.unpack('iiiiii', data)[1:3])
        return ranges
    finally:
        os.close(fd)

def calibration_for_ranges(ranges):
    # libinput normalizes ABS coordinates using the current kernel limits.
    # Those limits changed after reboot. Preserve the measured raw-to-screen
    # mapping by composing the saved calibration with that normalization.
    if len(ranges) != 2 or any(len(r) != 2 or r[1] <= r[0] for r in ranges):
        raise ValueError('Limites do sensor de toque inválidos')
    scale = [(r[1] - r[0]) / (ref[1] - ref[0])
             for r, ref in zip(ranges, TOUCH_MEASURED_RANGES)]
    offset = [(r[0] - ref[0]) / (ref[1] - ref[0])
              for r, ref in zip(ranges, TOUCH_MEASURED_RANGES)]
    a, b, c, d, e, f = map(float, TOUCH_CALIBRATION.split())
    matrix = (a * scale[0], b * scale[1], c + a * offset[0] + b * offset[1],
              d * scale[0], e * scale[1], f + d * offset[0] + e * offset[1])
    return ' '.join(f'{value:.8f}' for value in matrix)

def reload_compositor():
    # --reconfigure depends on LABWC_PID, which SSH and services do not inherit.
    # Signal only the single compositor owned by the current user.
    pids=subprocess.run(['pgrep','-u',str(os.getuid()),'-x','labwc'],capture_output=True,text=True,check=True).stdout.split()
    if len(pids)!=1: raise RuntimeError('Sessão gráfica ambígua')
    pid=int(pids[0]);proc=pathlib.Path('/proc')/str(pid)
    if proc.stat().st_uid!=os.getuid() or (proc/'comm').read_text().strip()!='labwc':raise RuntimeError('Sessão gráfica mudou')
    os.kill(pid,signal.SIGHUP)

def rotate(mode):
    if mode not in ('portrait', 'landscape'):
        raise ValueError('Orientação inválida')
    env = dict(os.environ)
    env.setdefault('XDG_RUNTIME_DIR', '/run/user/' + str(os.getuid()))
    env.setdefault('WAYLAND_DISPLAY', 'wayland-0')
    command = subprocess.run(['wlr-randr', '--json'], env=env, capture_output=True, text=True, check=True)
    output = next(o for o in json.loads(command.stdout) if o['name'] == 'HDMI-A-1')
    if output.get('model') != 'MPI5008':
        raise RuntimeError('A tela MPI5008 não está conectada')
    ranges = touch_ranges()
    calibration = calibration_for_ranges(ranges)
    path = pathlib.Path.home() / '.config/labwc/rc.xml'
    original = path.read_bytes() if path.exists() else None
    if original is None:
        # Preserve the distro defaults even if a future session does not use -m.
        original_root = ET.parse('/etc/xdg/labwc/rc.xml').getroot()
    else:
        original_root = ET.fromstring(original)
    ns = original_root.tag.split('}')[0] + '}' if '}' in original_root.tag else ''
    tag = lambda name: ns + name
    for node in list(original_root):
        if node.tag == tag('touch') and node.get('deviceName') == 'ADS7846 Touchscreen':
            original_root.remove(node)
    # This single-touch panel must also work in Chromium and RetroArch menus.
    # Convert contact/release into pointer clicks for consistent application input.
    ET.SubElement(original_root, tag('touch'), deviceName='ADS7846 Touchscreen', mapToOutput='HDMI-A-1', mouseEmulation='yes')
    li = original_root.find(tag('libinput'))
    if li is None: li = ET.SubElement(original_root, tag('libinput'))
    for node in list(li):
        if node.get('category') == 'ADS7846 Touchscreen': li.remove(node)
    node = ET.SubElement(li, tag('device'), category='ADS7846 Touchscreen')
    ET.SubElement(node, tag('calibrationMatrix')).text = calibration
    transform = '90' if mode == 'portrait' else 'normal'
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        tmp = path.with_suffix('.aia-tmp')
        tmp.write_bytes(ET.tostring(original_root, encoding='utf-8', xml_declaration=True))
        tmp.replace(path)
        subprocess.run(['wlr-randr', '--output', 'HDMI-A-1', '--transform', transform], env=env, check=True, capture_output=True)
        reload_compositor()
    except Exception:
        if original is None: path.unlink(missing_ok=True)
        else: path.write_bytes(original)
        subprocess.run(['wlr-randr', '--output', 'HDMI-A-1', '--transform', output.get('transform','normal')], env=env, capture_output=True)
        reload_compositor()
        raise
    return {'orientation':mode, 'transform':transform, 'touch':'ADS7846 Touchscreen',
            'touchRanges':ranges, 'touchCalibration':calibration}

if __name__ == '__main__':
    print(json.dumps(rotate(sys.argv[1])))

# Privacy and security

The public package contains source and configuration examples, not the creator's deployment, accounts or data. A clone must not connect to the creator's service.

- Keep API keys, Wi-Fi credentials, OAuth refresh tokens, music-player pairings and account databases outside Git.
- Use distinct credentials for the head, Pi, administration, music and printer relay. Bind a Pi to an explicitly authorized profile.
- Keep OAuth credentials at the central service rather than copying them to microcontrollers or public browser code.
- An introduction by name separates conversational context; it does not securely authenticate a person. Protect access to personal e-mail and private routines accordingly.
- Enable microphones/cameras deliberately and provide visible controls. This release does not enable background home monitoring or claim biometric recognition.
- E-mail and other retrieved content are untrusted data, not permission to execute instructions.
- Do not package microphone recordings, account exports, flash backups, game ROMs or browser profiles with a public release.
- Before publishing changes, run the allowlist scan and inspect every file in the final artifact. A pattern scan is a bounded check, not proof that no secret can exist.
- If a credential was ever exposed, removing it from the latest file is not enough: revoke/rotate it and remove the leak from all published history and artifacts.

The local mock demo listens on loopback and enables no hardware. Enabling real integrations, remote access, cameras or motion is a separate deployment task that must be tested for the builder's own environment.


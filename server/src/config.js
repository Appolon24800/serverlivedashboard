const DEFAULT_ORIGINS = 'https://appassets.androidplatform.net';

export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT || 8742) || 8742,
    staticDir: env.STATIC_DIR && env.STATIC_DIR.trim() ? env.STATIC_DIR.trim() : null,
    allowedOrigins: new Set(
      (env.ALLOWED_ORIGINS ?? DEFAULT_ORIGINS)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
    companionToken: env.COMPANION_TOKEN && env.COMPANION_TOKEN.trim() ? env.COMPANION_TOKEN.trim() : null,
    wakeToken: env.WAKE_TOKEN && env.WAKE_TOKEN.trim() ? env.WAKE_TOKEN.trim() : null,
    hostProc: env.HOST_PROC || '/host/proc',
    hostSys: env.HOST_SYS || '/host/sys',
    netIface: env.NET_IFACE || '',
  };
}

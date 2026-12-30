import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  attachTerminalWebSocketServer,
  closeTerminalSessionsForNode,
  closeTerminalSessionsForUser,
  getPendingTerminalSessionId,
  getTerminalSecurityConfig,
  handleRemoteTerminalExchange,
  updateTerminalSecurityConfig,
} from './server/terminalService.ts';
import {
  assertLoginRateLimit,
  authenticateUser,
  claimInitialAdmin,
  clearLoginFailures,
  getAuthStatus,
  issueSessionToken,
  issueTerminalUnlockToken,
  issueTotpChallengeToken,
  recordLoginFailure,
  requireAuth,
  revokeRawToken,
  revokeSessionToken,
  verifyTotpChallengeToken,
  verifyUserPassword,
  type AuthenticatedRequest,
} from './server/authService.ts';
import {
  disableTotp,
  enableTotpSetup,
  getTotpStatus,
  isTotpEnabled,
  regenerateTotpRecoveryCodes,
  startTotpSetup,
  verifyTotpOrRecoveryCode,
} from './server/totpService.ts';
import {
  blockIpAddress,
  getLocalFirewallStatus,
  unblockIpAddress,
} from './server/firewallService.ts';
import {
  collectSystemMetrics,
  getLatestMetrics,
  getTelemetryHistory,
  readActiveProcesses,
  startTelemetrySampler,
} from './server/telemetry.ts';
import {
  acknowledgeRemoteCommands,
  createRemoteNode,
  deleteRemoteNode,
  executeNodeControlAction,
  executeNodeToolAction,
  getAuthAuditSnapshot,
  getNetworkDefenseSnapshot,
  getNodePushToken,
  getNodeServerLogs,
  getNodeServerTools,
  getNodeSystemUpdates,
  getProcessDefenseSnapshot,
  ingestRemoteNodeMetrics,
  isNodeNotificationsEnabled,
  listClusterNodes,
  notifyLocalServerShutdown,
  pruneNodeDockerCache,
  rotatePushToken,
  startClusterMonitor,
  triggerNodeSystemUpgrade,
  updateNodeSettings,
  verifyAgentPullToken,
} from './server/clusterService.ts';
import { addWatchlistIp, removeWatchlistIp } from './server/networkDefenseService.ts';
import { addProcessWatch, deleteProcessWatch } from './server/processDefenseService.ts';
import { resetNodeTrafficStats } from './server/trafficService.ts';
import { listHostServices, performHostServiceAction } from './server/serviceManager.ts';
import {
  addCustomNginxDir,
  addLocalComposePath,
  checkSystemUpdates,
  createDockerComposeFile,
  createNginxConfigFile,
  getLocalServerToolsSnapshot,
  isValidDockerTarget,
  performDockerComposeAction,
  performPm2Action,
  performSystemUpgrade,
  readServerLogs,
  reloadNginxService,
  removeCustomNginxDir,
  removeLocalComposePath,
  runNginxConfigTest,
  saveDockerComposeFile,
  saveNginxConfigFile,
  savePm2EcosystemConfig,
} from './server/serverConfigService.ts';
import {
  clearAlertHistory,
  dispatchServerLoginAlert,
  getAlertConfigDTO,
  getAlertHistory,
  sendTelegramDigestNow,
  sendTestPwaNotification,
  sendTestTelegramNotification,
  setMaintenanceMode,
  simulateNodeLimitAlert,
  startTelegramDigestScheduler,
  updateAlertConfig,
} from './server/alertService.ts';
import {
  acknowledgeAllOpenIncidents,
  listIncidents,
  recordIncident,
  updateIncidentStatus,
} from './server/incidentService.ts';
import {
  getPwaPushStatus,
  registerPwaPushSubscription,
  setPwaPushEnabled,
  unregisterPwaPushSubscription,
} from './server/pushService.ts';
import {
  createUptimeMonitor,
  deleteUptimeMonitor,
  listUptimeMonitors,
  startUptimeMonitor,
  triggerUptimeCheck,
  updateUptimeMonitor,
} from './server/uptimeService.ts';
import {
  createContainer,
  deleteContainer,
  detectDockerSocket,
  getContainerLogs,
  getDockerMode,
  listContainers,
  performContainerAction,
  toRemoteContainerMetric,
  updateContainerConfig,
} from './server/dockerService.ts';
import {
  createFolder,
  deleteEntry,
  ensureStorageInitialized,
  listFiles,
  PathAccessError,
  readTextPreview,
  renameEntry,
  resolveConfinedPath,
  saveUploadedFile,
  writeTextFile,
} from './server/fileService.ts';
import { clearAuditLogs, readAuditLogs, recordServerActivity } from './server/auditService.ts';
import {
  buildAgentInstallerScript,
  readAgentScript,
  resolveRequestHubUrl,
} from './server/agentInstaller.ts';

function getActor(req: AuthenticatedRequest): { user?: string; sourceIp?: string } {
  const rawIp = req.ip || req.socket.remoteAddress || 'Panel Web';
  return {
    user: req.authUser?.username || 'Admin',
    sourceIp: rawIp.replace(/^::ffff:/, '').slice(0, 64),
  };
}

const PORT = Number(process.env.PORT) || 3000;
const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(express.json({ limit: '10mb' }));
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof SyntaxError && 'status' in err && (err as { status: number }).status === 400 && 'body' in err) {
    res.status(400).json({ error: 'Format JSON payload tidak valid.' });
    return;
  }
  next(err);
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 100 * 1024 * 1024,
    files: 20,
  },
});

// Authentication APIs
app.get('/api/auth/status', async (req, res) => {
  try {
    const status = await getAuthStatus(req.headers.authorization);
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/setup', async (req, res) => {
  const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');
  try {
    assertLoginRateLimit(clientIp);
    const username = typeof req.body?.username === 'string' ? req.body.username : 'admin';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rememberMe = Boolean(req.body?.rememberMe);
    const result = await claimInitialAdmin(username, password, rememberMe);
    clearLoginFailures(clientIp);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'auth',
      action: 'admin_setup',
      description: `Akun admin awal "${result.username}" berhasil dikonfigurasi`,
      user: result.username,
      sourceIp: clientIp,
    });
    res.status(201).json(result);
  } catch (err) {
    recordLoginFailure(clientIp);
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rememberMe = Boolean(req.body?.rememberMe);
    const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');
    const result = await authenticateUser(clientIp, username, password, rememberMe);

    if (await isTotpEnabled(result.username)) {
      const challengeToken = issueTotpChallengeToken(result.username, rememberMe);
      res.json({
        requiresTotp: true,
        challengeToken,
        username: result.username,
      });
      return;
    }

    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 90) : '';
    const localNotifEnabled = await isNodeNotificationsEnabled('local-node');
    void dispatchServerLoginAlert({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      username: result.username,
      sourceIp: clientIp,
      method: 'Dashboard Login',
      detail: ua || undefined,
      nodeNotificationsEnabled: localNotifEnabled,
    });
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'auth',
      action: 'login',
      description: `User "${result.username}" berhasil login ke panel web jagAku dari IP ${clientIp}`,
      user: result.username,
      sourceIp: clientIp,
    });
    res.json(result);
  } catch (err) {
    const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');
    const attemptedUser = typeof req.body?.username === 'string' ? req.body.username.trim().slice(0, 64) : 'unknown';
    void recordIncident({
      severity: 'high',
      category: 'security',
      title: `Failed Hub Login (${attemptedUser || 'unknown'})`,
      detail: `Percobaan login dashboard gagal dari IP ${clientIp} (${(err as Error).message})`,
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      nodeRole: 'hub',
      sourceTag: 'Hub Web Auth',
      sourceIp: clientIp,
      username: attemptedUser || 'unknown',
      dedupeKey: `failed-login:${clientIp}:${attemptedUser}`,
      dedupeMs: 10_000,
    });
    res.status(401).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/verify-totp', async (req, res) => {
  try {
    const challengeToken =
      typeof req.body?.challengeToken === 'string' ? req.body.challengeToken.trim() : '';
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');

    assertLoginRateLimit(clientIp);
    const challenge = verifyTotpChallengeToken(challengeToken);
    if (!challenge) {
      res.status(401).json({ error: 'Sesi verifikasi 2FA kedaluwarsa. Silakan login ulang.' });
      return;
    }

    const verify = await verifyTotpOrRecoveryCode(challenge.sub, code);
    if (!verify.valid) {
      recordLoginFailure(clientIp);
      void recordIncident({
        severity: 'high',
        category: 'security',
        title: `Failed 2FA Verification (${challenge.sub})`,
        detail: `Kode 2FA / kode pemulihan tidak valid untuk akun "${challenge.sub}" dari IP ${clientIp}`,
        nodeId: 'local-node',
        nodeName: 'Panel Web jagAku',
        nodeRole: 'hub',
        sourceTag: 'Hub Web Auth (2FA)',
        sourceIp: clientIp,
        username: challenge.sub,
        dedupeKey: `failed-2fa:${clientIp}:${challenge.sub}`,
        dedupeMs: 10_000,
      });
      res.status(401).json({ error: 'Kode 2FA atau kode pemulihan tidak valid.' });
      return;
    }

    clearLoginFailures(clientIp);
    const token = issueSessionToken(challenge.sub, Boolean(challenge.rememberMe));
    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 90) : '';
    const localNotifEnabled = await isNodeNotificationsEnabled('local-node');
    void dispatchServerLoginAlert({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      username: challenge.sub,
      sourceIp: clientIp,
      method: verify.usedRecoveryCode ? 'Dashboard Login (2FA Recovery)' : 'Dashboard Login (2FA)',
      detail: ua || undefined,
      nodeNotificationsEnabled: localNotifEnabled,
    });
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'auth',
      action: verify.usedRecoveryCode ? 'login_2fa_recovery' : 'login_2fa',
      description: `User "${challenge.sub}" berhasil login dengan verifikasi 2FA${
        verify.usedRecoveryCode ? ` (kode pemulihan, sisa ${verify.remainingRecoveryCodes})` : ''
      } dari IP ${clientIp}`,
      user: challenge.sub,
      sourceIp: clientIp,
    });
    res.json({
      token,
      username: challenge.sub,
      usedRecoveryCode: verify.usedRecoveryCode,
      remainingRecoveryCodes: verify.remainingRecoveryCodes,
    });
  } catch (err) {
    res.status(401).json({ error: (err as Error).message });
  }
});

// 2FA TOTP Management APIs (authenticated)
app.get('/api/auth/totp/status', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const username = req.authUser?.username || 'admin';
    const status = await getTotpStatus(username);
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/totp/setup', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const username = req.authUser?.username || 'admin';
    const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');
    await verifyUserPassword(clientIp, username, password);
    const data = await startTotpSetup(username);
    res.json(data);
  } catch (err) {
    res.status(401).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/totp/enable', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const username = req.authUser?.username || 'admin';
    const { recoveryCodes } = await enableTotpSetup(username, code);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'auth',
      action: 'totp_enable',
      description: `User "${username}" mengaktifkan perlindungan 2FA (TOTP)`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true, recoveryCodes });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/totp/disable', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const username = req.authUser?.username || 'admin';
    const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');
    await verifyUserPassword(clientIp, username, password);
    await disableTotp(username, code);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'auth',
      action: 'totp_disable',
      description: `User "${username}" menonaktifkan perlindungan 2FA (TOTP)`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/totp/regenerate-recovery', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const username = req.authUser?.username || 'admin';
    const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');
    await verifyUserPassword(clientIp, username, password);
    const { recoveryCodes } = await regenerateTotpRecoveryCodes(username, code);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'auth',
      action: 'totp_recovery_regen',
      description: `User "${username}" membuat ulang kode pemulihan 2FA`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true, recoveryCodes });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.authUser?.jti) {
    revokeSessionToken(req.authUser.jti);
  }
  if (req.authUser?.username) {
    closeTerminalSessionsForUser(req.authUser.username, 'Sesi dashboard logout.');
  }
  const actor = getActor(req);
  void recordServerActivity({
    nodeId: 'local-node',
    nodeName: 'Panel Web jagAku',
    category: 'auth',
    action: 'logout',
    description: `User "${actor.user}" logout dari panel web jagAku`,
    user: actor.user,
    sourceIp: actor.sourceIp,
  });
  res.json({ ok: true });
});

// Agent endpoints (authenticated via per-node token or JAGAKU_AGENT_TOKEN)
app.post('/api/cluster/ingest', async (req, res) => {
  try {
    const headerNodeId =
      typeof req.headers['x-node-id'] === 'string' ? req.headers['x-node-id'] : '';
    const bodyNodeId = typeof req.body?.nodeId === 'string' ? req.body.nodeId : '';
    const nodeId = (headerNodeId || bodyNodeId).trim();

    const authHeader = req.headers.authorization;
    const customToken =
      typeof req.headers['x-node-token'] === 'string' ? req.headers['x-node-token'] : '';
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : customToken.trim();

    if (!nodeId || !token) {
      res.status(401).json({ error: 'Header X-Node-Id dan Bearer token wajib disertakan' });
      return;
    }

    const result = await ingestRemoteNodeMetrics(nodeId, token, req.body ?? {});
    const terminalSessionId = getPendingTerminalSessionId(result.node.id);
    res.json({
      ok: true,
      status: result.node.status,
      commands: result.commands,
      terminalSessionId,
      dockerComposePaths: result.dockerComposePaths,
      pingTarget: result.pingTarget,
    });
  } catch (err) {
    res.status(401).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/ingest/ack', async (req, res) => {
  try {
    const headerNodeId =
      typeof req.headers['x-node-id'] === 'string' ? req.headers['x-node-id'] : '';
    const bodyNodeId = typeof req.body?.nodeId === 'string' ? req.body.nodeId : '';
    const nodeId = (headerNodeId || bodyNodeId).trim();

    const authHeader = req.headers.authorization;
    const customToken =
      typeof req.headers['x-node-token'] === 'string' ? req.headers['x-node-token'] : '';
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : customToken.trim();

    if (!nodeId || !token) {
      res.status(401).json({ error: 'Header X-Node-Id dan Bearer token wajib disertakan' });
      return;
    }

    await acknowledgeRemoteCommands(nodeId, token, req.body?.results);
    res.json({ ok: true });
  } catch (err) {
    res.status(401).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/ingest/terminal', async (req, res) => {
  try {
    const headerNodeId =
      typeof req.headers['x-node-id'] === 'string' ? req.headers['x-node-id'] : '';
    const bodyNodeId = typeof req.body?.nodeId === 'string' ? req.body.nodeId : '';
    const nodeId = (headerNodeId || bodyNodeId).trim();

    const authHeader = req.headers.authorization;
    const customToken =
      typeof req.headers['x-node-token'] === 'string' ? req.headers['x-node-token'] : '';
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : customToken.trim();

    if (!nodeId || !token) {
      res.status(401).json({ error: 'Header X-Node-Id dan Bearer token wajib disertakan' });
      return;
    }

    const reply = await handleRemoteTerminalExchange(nodeId, token, req.body ?? {});
    res.json(reply);
  } catch (err) {
    res.status(401).json({ error: (err as Error).message });
  }
});

// Public Push Agent Installer & Script endpoints (no secrets embedded)
app.get('/api/agent/install', (req, res) => {
  const defaultHubUrl = resolveRequestHubUrl(req.headers, req.protocol);
  const installer = buildAgentInstallerScript(defaultHubUrl);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(installer);
});

app.get('/api/agent/script', async (_req, res) => {
  try {
    const script = await readAgentScript();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(script);
  } catch (err) {
    res.status(500).type('text/plain').send(`# Error loading jagaku-agent.sh: ${(err as Error).message}\n`);
  }
});

app.get('/api/agent/metrics', async (req, res) => {
  if (
    !verifyAgentPullToken(
      req.headers.authorization,
      req.headers['x-jagaku-agent-token'] as string | undefined
    )
  ) {
    res.status(401).json({ error: 'JAGAKU_AGENT_TOKEN tidak valid atau belum dikonfigurasi' });
    return;
  }
  const latest = getLatestMetrics() ?? (await collectSystemMetrics(getDockerMode()));
  const [dockerRes, serviceRes] = await Promise.all([listContainers(), listHostServices()]);
  res.json({
    ...latest,
    containers: dockerRes.containers.map(toRemoteContainerMetric),
    services: serviceRes.services,
    servicesMode: serviceRes.mode,
  });
});

app.post('/api/agent/control', async (req, res) => {
  if (
    !verifyAgentPullToken(
      req.headers.authorization,
      req.headers['x-jagaku-agent-token'] as string | undefined
    )
  ) {
    res.status(401).json({ error: 'JAGAKU_AGENT_TOKEN tidak valid atau belum dikonfigurasi' });
    return;
  }
  try {
    const targetType = req.body?.targetType as 'container' | 'service';
    const targetId = typeof req.body?.targetId === 'string' ? req.body.targetId.trim() : '';
    const action = req.body?.action as 'start' | 'stop' | 'restart';
    if ((targetType !== 'container' && targetType !== 'service') || !targetId) {
      res.status(400).json({ error: 'Target kontrol tidak valid' });
      return;
    }
    if (!['start', 'stop', 'restart'].includes(action)) {
      res.status(400).json({ error: 'Aksi harus start, stop, atau restart' });
      return;
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$/.test(targetId) || targetId.includes('..')) {
      res.status(400).json({ error: 'Format ID/nama target tidak valid' });
      return;
    }

    if (targetType === 'container') {
      await performContainerAction(targetId, action);
    } else {
      await performHostServiceAction(targetId, action);
    }
    res.json({
      ok: true,
      message: `${targetType === 'container' ? 'Container' : 'Service'} ${targetId} berhasil di-${action}.`,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/agent/tools', async (req, res) => {
  if (
    !verifyAgentPullToken(
      req.headers.authorization,
      req.headers['x-jagaku-agent-token'] as string | undefined
    )
  ) {
    res.status(401).json({ error: 'JAGAKU_AGENT_TOKEN tidak valid atau belum dikonfigurasi' });
    return;
  }
  try {
    const snapshot = await getLocalServerToolsSnapshot();
    res.json(snapshot);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get('/api/agent/tools/logs', async (req, res) => {
  if (
    !verifyAgentPullToken(
      req.headers.authorization,
      req.headers['x-jagaku-agent-token'] as string | undefined
    )
  ) {
    res.status(401).json({ error: 'JAGAKU_AGENT_TOKEN tidak valid atau belum dikonfigurasi' });
    return;
  }
  try {
    const src = req.query.source as 'nginx-access' | 'nginx-error' | 'pm2-out' | 'pm2-err' | 'docker';
    if (!['nginx-access', 'nginx-error', 'pm2-out', 'pm2-err', 'docker'].includes(src)) {
      res.status(400).json({ error: 'Sumber log tidak valid' });
      return;
    }
    const result = await readServerLogs({
      source: src,
      linesLimit: Number(req.query.lines) || 120,
      query: typeof req.query.q === 'string' ? req.query.q : undefined,
      appName: typeof req.query.app === 'string' ? req.query.app : undefined,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/agent/tools/action', async (req, res) => {
  if (
    !verifyAgentPullToken(
      req.headers.authorization,
      req.headers['x-jagaku-agent-token'] as string | undefined
    )
  ) {
    res.status(401).json({ error: 'JAGAKU_AGENT_TOKEN tidak valid atau belum dikonfigurasi' });
    return;
  }
  try {
    const tool = req.body?.tool;
    const action = req.body?.action;
    if (tool === 'nginx') {
      if (action === 'test') {
        const testResult = await runNginxConfigTest();
        res.json({ ok: testResult.ok, message: testResult.output, testResult });
        return;
      }
      if (action === 'reload') {
        const testResult = await reloadNginxService();
        res.json({ ok: true, message: 'Nginx berhasil di-reload.', testResult });
        return;
      }
      if (action === 'save-config') {
        const out = await saveNginxConfigFile(String(req.body?.targetId ?? ''), String(req.body?.content ?? ''));
        res.json({ ok: out.testResult.ok, message: out.testResult.output, testResult: out.testResult });
        return;
      }
      if (action === 'add-dir') {
        const dir = String(req.body?.dirPath ?? req.body?.targetId ?? '');
        const out = await addCustomNginxDir(dir);
        res.json({ ok: true, message: `Direktori Nginx ditambahkan (${out.customDirs.length} kustom).` });
        return;
      }
      if (action === 'remove-dir') {
        const dir = String(req.body?.dirPath ?? req.body?.targetId ?? '');
        await removeCustomNginxDir(dir);
        res.json({ ok: true, message: `Direktori kustom "${dir}" dihapus.` });
        return;
      }
      if (action === 'create-config') {
        const out = await createNginxConfigFile(
          String(req.body?.dirPath ?? ''),
          String(req.body?.fileName ?? ''),
          typeof req.body?.content === 'string' ? req.body.content : undefined
        );
        res.json({
          ok: out.testResult.ok,
          message: `Berkas ${req.body?.fileName} dibuat.`,
          testResult: out.testResult,
          fileId: out.fileId,
        });
        return;
      }
    } else if (tool === 'docker') {
      if (action === 'add-compose-path') {
        const p = String(req.body?.dirPath ?? req.body?.targetId ?? '');
        await addLocalComposePath(p);
        res.json({ ok: true, message: `Lokasi Docker Compose "${p}" ditambahkan.` });
        return;
      }
      if (action === 'remove-compose-path') {
        const p = String(req.body?.dirPath ?? req.body?.targetId ?? '');
        await removeLocalComposePath(p);
        res.json({ ok: true, message: `Lokasi Docker Compose "${p}" dihapus.` });
        return;
      }
      if (action === 'create-compose') {
        const p = String(req.body?.dirPath ?? req.body?.targetId ?? '');
        const created = await createDockerComposeFile(
          p,
          typeof req.body?.content === 'string' ? req.body.content : undefined
        );
        await addLocalComposePath(created.filePath);
        res.json({ ok: created.ok, message: created.message, fileId: created.filePath });
        return;
      }
      if (action === 'save-compose') {
        const out = await saveDockerComposeFile(
          String(req.body?.targetId ?? ''),
          String(req.body?.content ?? '')
        );
        res.json(out);
        return;
      }
      if (
        action === 'compose-up' ||
        action === 'compose-down' ||
        action === 'compose-restart' ||
        action === 'compose-pull' ||
        action === 'compose-stop'
      ) {
        const composeAct = action.replace('compose-', '') as 'up' | 'down' | 'restart' | 'pull' | 'stop';
        const out = await performDockerComposeAction(
          String(req.body?.targetId ?? req.body?.dirPath ?? ''),
          composeAct
        );
        res.json(out);
        return;
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        const target = String(req.body?.targetId ?? '').trim();
        if (!isValidDockerTarget(target)) {
          res.status(400).json({ error: 'Nama/ID container Docker tidak valid' });
          return;
        }
        const updated = await performContainerAction(target, action);
        res.json({ ok: true, message: `Container ${updated.name} -> ${updated.status}` });
        return;
      }
    } else if (tool === 'pm2') {
      if (action === 'save-ecosystem') {
        const out = await savePm2EcosystemConfig(String(req.body?.content ?? ''));
        res.json(out);
        return;
      }
      const updated = await performPm2Action(String(req.body?.targetId ?? ''), action);
      res.json({ ok: true, message: `PM2 ${updated.name} -> ${updated.status}` });
      return;
    }
    res.status(400).json({ error: 'Aksi server tools tidak valid' });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Protect all system, Docker, services, file, cluster, and alert admin routes
app.use('/api/system', requireAuth);
app.use('/api/docker', requireAuth);
app.use('/api/services', requireAuth);
app.use('/api/files', requireAuth);
app.use('/api/cluster', requireAuth);
app.use('/api/alerts', requireAuth);
app.use('/api/uptime', requireAuth);
app.use('/api/terminal', requireAuth);
app.use('/api/security', requireAuth);
app.use('/api/incidents', requireAuth);
app.use('/api/auth-audit', requireAuth);
app.use('/api/network-defense', requireAuth);
app.use('/api/process-defense', requireAuth);

// Threat & Incident Queue APIs (manual-only status transitions; isolated from alert history clearing)
app.get('/api/incidents', async (req, res) => {
  try {
    const severity = typeof req.query.severity === 'string' ? req.query.severity : 'all';
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
    const data = await listIncidents({ severity, status, nodeId, q, limit });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/incidents/ack-all-open', async (req: AuthenticatedRequest, res) => {
  try {
    const actor = getActor(req);
    const actorName = actor.user || 'admin';
    const result = await acknowledgeAllOpenIncidents(actorName);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'incidents_ack_all',
      description: `User "${actorName}" menandai ${result.updatedCount} insiden OPEN menjadi ACKNOWLEDGED`,
      user: actorName,
      sourceIp: actor.sourceIp,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/incidents/:id/status', async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const statusRaw = typeof req.body?.status === 'string' ? req.body.status.trim() : '';
    if (statusRaw !== 'open' && statusRaw !== 'acknowledged' && statusRaw !== 'resolved') {
      res.status(400).json({ error: 'Status harus salah satu dari: open, acknowledged, resolved' });
      return;
    }
    const actor = getActor(req);
    const actorName = actor.user || 'admin';
    const updated = await updateIncidentStatus(id, statusRaw, actorName);
    if (!updated) {
      res.status(404).json({ error: 'Insiden tidak ditemukan' });
      return;
    }
    void recordServerActivity({
      nodeId: updated.nodeId,
      nodeName: updated.nodeName,
      category: 'config',
      action: `incident_${statusRaw}`,
      description: `User "${actorName}" mengubah status insiden "${updated.title}" menjadi ${statusRaw.toUpperCase()}`,
      user: actorName,
      sourceIp: actor.sourceIp,
    });
    res.json({ incident: updated });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Firewall (UFW) & Fail2ban IP Controls (local server)
app.get('/api/security/firewall', async (_req, res) => {
  try {
    const status = await getLocalFirewallStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/security/firewall/block', async (req: AuthenticatedRequest, res) => {
  try {
    const methodRaw = typeof req.body?.method === 'string' ? req.body.method : 'auto';
    const method: 'auto' | 'ufw' | 'fail2ban' =
      methodRaw === 'ufw' || methodRaw === 'fail2ban' ? methodRaw : 'auto';
    const jail = typeof req.body?.jail === 'string' ? req.body.jail : undefined;
    const result = await blockIpAddress(req.body?.ip, {
      method,
      jail,
      actor: getActor(req),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/security/firewall/unblock', async (req: AuthenticatedRequest, res) => {
  try {
    const methodRaw = typeof req.body?.method === 'string' ? req.body.method : 'ufw';
    const method: 'ufw' | 'fail2ban' = methodRaw === 'fail2ban' ? 'fail2ban' : 'ufw';
    const jail = typeof req.body?.jail === 'string' ? req.body.jail : undefined;
    const ruleNum =
      typeof req.body?.ruleNum === 'number' && Number.isInteger(req.body.ruleNum)
        ? req.body.ruleNum
        : undefined;
    const result = await unblockIpAddress(req.body?.ip, {
      method,
      jail,
      ruleNum,
      actor: getActor(req),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Terminal Extra Security APIs
app.get('/api/terminal/security', async (_req, res) => {
  try {
    const config = await getTerminalSecurityConfig();
    res.json({ config });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/terminal/unlock', async (req: AuthenticatedRequest, res) => {
  try {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const actor = getActor(req);
    const username = req.authUser?.username || 'admin';
    const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');

    await verifyUserPassword(clientIp, username, password);
    const config = await getTerminalSecurityConfig();
    const { token, expiresAt } = issueTerminalUnlockToken(username, config.unlockDurationMinutes);

    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'auth',
      action: 'terminal_unlock',
      description: `User "${username}" memverifikasi kata sandi dan membuka kunci akses Web Terminal (${config.unlockDurationMinutes} menit)`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    void recordIncident({
      severity: 'medium',
      category: 'access',
      title: `Web Terminal Unlocked (${username})`,
      detail: `User "${username}" membuka kunci akses Web Terminal selama ${config.unlockDurationMinutes} menit dari IP ${actor.sourceIp}`,
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      nodeRole: 'hub',
      sourceTag: 'Web Terminal Access',
      sourceIp: actor.sourceIp,
      username,
      dedupeKey: `terminal-unlock:${username}:${actor.sourceIp}`,
      dedupeMs: 10_000,
    });

    res.json({
      terminalToken: token,
      expiresAt,
      expiresInSeconds: Math.max(60, Math.floor((expiresAt - Date.now()) / 1000)),
    });
  } catch (err) {
    res.status(401).json({ error: (err as Error).message });
  }
});

app.post('/api/terminal/lock', (req: AuthenticatedRequest, res) => {
  const token = typeof req.body?.terminalToken === 'string' ? req.body.terminalToken.trim() : '';
  if (token) {
    revokeRawToken(token);
  }
  const username = req.authUser?.username || 'admin';
  closeTerminalSessionsForUser(username, 'Akses terminal dikunci secara manual.');
  const actor = getActor(req);
  void recordServerActivity({
    nodeId: 'local-node',
    nodeName: 'Panel Web jagAku',
    category: 'auth',
    action: 'terminal_lock',
    description: `User "${username}" mengunci kembali akses Web Terminal`,
    user: actor.user,
    sourceIp: actor.sourceIp,
  });
  res.json({ ok: true });
});

app.put('/api/terminal/security', async (req: AuthenticatedRequest, res) => {
  try {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const username = req.authUser?.username || 'admin';
    const clientIp = (req.ip || 'unknown').replace(/^::ffff:/, '');
    await verifyUserPassword(clientIp, username, password);

    const config = await updateTerminalSecurityConfig({
      requireReauth: typeof req.body?.requireReauth === 'boolean' ? req.body.requireReauth : undefined,
      unlockDurationMinutes:
        typeof req.body?.unlockDurationMinutes === 'number'
          ? req.body.unlockDurationMinutes
          : undefined,
      idleTimeoutMinutes:
        typeof req.body?.idleTimeoutMinutes === 'number'
          ? req.body.idleTimeoutMinutes
          : undefined,
      commandGuardEnabled:
        typeof req.body?.commandGuardEnabled === 'boolean'
          ? req.body.commandGuardEnabled
          : undefined,
    });

    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'terminal_security_update',
      description: `Memperbarui kebijakan pengaman terminal (Re-auth: ${
        config.requireReauth ? 'Aktif' : 'Nonaktif'
      }, Idle: ${config.idleTimeoutMinutes}m, Command Guard: ${
        config.commandGuardEnabled ? 'Aktif' : 'Nonaktif'
      })`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });

    res.json({ config });
  } catch (err) {
    res.status(401).json({ error: (err as Error).message });
  }
});

// System & Telemetry APIs
app.get('/api/system/metrics', async (_req, res) => {
  try {
    const latest = getLatestMetrics();
    if (latest) {
      res.json(latest);
      return;
    }
    const mode = await detectDockerSocket();
    const metrics = await collectSystemMetrics(mode);
    res.json(metrics);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

function parseTelemetryRange(raw: unknown): '1m' | '5m' | '15m' | '1h' {
  if (raw === '1m' || raw === '5m' || raw === '15m' || raw === '1h') {
    return raw;
  }
  return '5m';
}

app.get('/api/system/history', (req, res) => {
  const range = parseTelemetryRange(req.query.range);
  res.json({ points: getTelemetryHistory(range) });
});

app.get('/api/system/processes', async (_req, res) => {
  try {
    const processes = await readActiveProcesses();
    res.json({ processes });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get('/api/system/updates', async (_req, res) => {
  try {
    const status = await checkSystemUpdates();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/system/updates/upgrade', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await performSystemUpgrade();
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'system',
      action: 'system_upgrade',
      description: `Menjalankan pembaruan paket sistem lokal (${result.ok ? 'Selesai' : 'Gagal'})`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Multi-Server Cluster & Activity Audit APIs
app.get('/api/cluster/activity', async (req, res) => {
  try {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
    const logs = await readAuditLogs({ nodeId, category, limit });
    res.json({ logs });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.delete('/api/cluster/activity', async (req: AuthenticatedRequest, res) => {
  try {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : undefined;
    await clearAuditLogs(nodeId);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get('/api/cluster/nodes', async (req, res) => {
  try {
    const range = parseTelemetryRange(req.query.range);
    const nodes = await listClusterNodes(range);
    res.json({ nodes });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Lightweight counts for sidebar badges
app.get('/api/cluster/defense-badges', async (_req, res) => {
  try {
    const [authData, netData, procData] = await Promise.all([
      getAuthAuditSnapshot('all'),
      getNetworkDefenseSnapshot('all'),
      getProcessDefenseSnapshot('all'),
    ]);
    res.json({
      activeSessions: authData.sessions.length,
      activeSockets: netData.totalSockets,
      watchedProcesses: procData.watches.length,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Authentication & SSH Audit APIs
app.get('/api/auth-audit', async (req, res) => {
  try {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : 'all';
    const data = await getAuthAuditSnapshot(nodeId);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Network & Socket Defense APIs
app.get('/api/network-defense', async (req, res) => {
  try {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : 'all';
    const data = await getNetworkDefenseSnapshot(nodeId);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/network-defense/watchlist', async (req: AuthenticatedRequest, res) => {
  try {
    const watchlist = await addWatchlistIp(req.body?.ip, req.body?.note);
    const addedIp = String(req.body?.ip || '').trim() || watchlist[0]?.ip || '-';
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'watchlist_add',
      description: `Menambahkan IP ${addedIp} ke daftar pantau Network Watchdog`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.status(201).json({ watchlist });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/network-defense/watchlist/:ip', async (req: AuthenticatedRequest, res) => {
  try {
    const rawIp = decodeURIComponent(String(req.params.ip || ''));
    await removeWatchlistIp(rawIp);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'watchlist_remove',
      description: `Menghapus IP ${rawIp} dari daftar pantau Network Watchdog`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Process Integrity & Database Services APIs
app.get('/api/process-defense', async (req, res) => {
  try {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : 'all';
    const data = await getProcessDefenseSnapshot(nodeId);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/process-defense/watches', async (req: AuthenticatedRequest, res) => {
  try {
    const rule = await addProcessWatch({
      label: req.body?.label,
      type: req.body?.type,
      pattern: req.body?.pattern,
      nodeId: req.body?.nodeId,
    });
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: rule.nodeId === 'all' ? 'local-node' : rule.nodeId,
      nodeName: 'Panel Web jagAku',
      category: 'service',
      action: 'process_watch_add',
      description: `Menambahkan Process Watch "${rule.label}" (${rule.type}: ${rule.pattern})`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.status(201).json({ rule });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/process-defense/watches/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id || '');
    await deleteProcessWatch(id);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'service',
      action: 'process_watch_remove',
      description: `Menghapus aturan Process Watch (${id})`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/nodes', async (req: AuthenticatedRequest, res) => {
  try {
    const created = await createRemoteNode(req.body ?? {}, getActor(req));
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/cluster/nodes/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const updated = await updateNodeSettings(req.params.id, req.body ?? {}, getActor(req));
    if (updated.thresholds.terminalEnabled === false) {
      closeTerminalSessionsForNode(updated.id);
    }
    res.json({ node: updated });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/nodes/:id/rotate-token', async (req: AuthenticatedRequest, res) => {
  try {
    const ingestToken = await rotatePushToken(req.params.id, getActor(req));
    res.json({ ingestToken });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/cluster/nodes/:id/token', async (req, res) => {
  try {
    const token = await getNodePushToken(req.params.id);
    res.json({ token });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/nodes/:id/control', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await executeNodeControlAction(
      req.params.id,
      {
        targetType: req.body?.targetType,
        targetId: req.body?.targetId,
        action: req.body?.action,
      },
      getActor(req)
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/cluster/nodes/:id', async (req: AuthenticatedRequest, res) => {
  try {
    await deleteRemoteNode(req.params.id, getActor(req));
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/nodes/:id/traffic-reset', async (req: AuthenticatedRequest, res) => {
  try {
    await resetNodeTrafficStats(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/nodes/:id/docker-prune', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await pruneNodeDockerCache(req.params.id, getActor(req));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Multi-server Nginx Config/Logs & PM2 Management APIs
app.get('/api/cluster/nodes/:id/tools', async (req, res) => {
  try {
    const data = await getNodeServerTools(req.params.id);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/cluster/nodes/:id/tools/logs', async (req, res) => {
  try {
    const src = req.query.source as 'nginx-access' | 'nginx-error' | 'pm2-out' | 'pm2-err' | 'docker';
    if (!['nginx-access', 'nginx-error', 'pm2-out', 'pm2-err', 'docker'].includes(src)) {
      res.status(400).json({ error: 'Sumber log tidak valid' });
      return;
    }
    const data = await getNodeServerLogs(req.params.id, {
      source: src,
      linesLimit: Number(req.query.lines) || 120,
      query: typeof req.query.q === 'string' ? req.query.q : undefined,
      appName: typeof req.query.app === 'string' ? req.query.app : undefined,
    });
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/nodes/:id/tools/action', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await executeNodeToolAction(
      req.params.id,
      {
        tool: req.body?.tool,
        action: req.body?.action,
        targetId: typeof req.body?.targetId === 'string' ? req.body.targetId : undefined,
        content: typeof req.body?.content === 'string' ? req.body.content : undefined,
        dirPath: typeof req.body?.dirPath === 'string' ? req.body.dirPath : undefined,
        fileName: typeof req.body?.fileName === 'string' ? req.body.fileName : undefined,
      },
      getActor(req)
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/cluster/nodes/:id/updates', async (req, res) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const data = await getNodeSystemUpdates(req.params.id, refresh);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/cluster/nodes/:id/updates/upgrade', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await triggerNodeSystemUpgrade(req.params.id, getActor(req));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Host System Services APIs (local node)
app.get('/api/services', async (_req, res) => {
  try {
    const data = await listHostServices();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/services/:name/action', async (req: AuthenticatedRequest, res) => {
  try {
    const action = req.body?.action as 'start' | 'stop' | 'restart';
    if (!['start', 'stop', 'restart'].includes(action)) {
      res.status(400).json({ error: 'Aksi service tidak valid' });
      return;
    }
    const service = await performHostServiceAction(req.params.name, action, getActor(req));
    res.json({ service });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Telegram Alert & Threshold APIs
app.get('/api/alerts/config', async (_req, res) => {
  try {
    const [config, history] = await Promise.all([getAlertConfigDTO(), getAlertHistory()]);
    res.json({ config, history });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.put('/api/alerts/config', async (req: AuthenticatedRequest, res) => {
  try {
    const config = await updateAlertConfig(req.body ?? {});
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'alert_config_update',
      description: `Memperbarui konfigurasi notifikasi Telegram & batas limit global`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ config });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/alerts/test', async (req, res) => {
  try {
    const event = await sendTestTelegramNotification({
      botToken: typeof req.body?.botToken === 'string' ? req.body.botToken : undefined,
      chatId: typeof req.body?.chatId === 'string' ? req.body.chatId : undefined,
      messageThreadId: typeof req.body?.messageThreadId === 'string' ? req.body.messageThreadId : undefined,
    });
    res.json({ event });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/alerts/simulate', async (req, res) => {
  try {
    const nodeId = typeof req.body?.nodeId === 'string' ? req.body.nodeId : 'local-node';
    const metricRaw = typeof req.body?.metric === 'string' ? req.body.metric : 'cpu';
    const metricKind: 'cpu' | 'battery' | 'power' | 'login' =
      metricRaw === 'battery' || metricRaw === 'power' || metricRaw === 'login' ? metricRaw : 'cpu';
    const nodes = await listClusterNodes();
    const target = nodes.find((n) => n.id === nodeId) ?? nodes[0];
    if (!target) {
      res.status(404).json({ error: 'Server tidak ditemukan' });
      return;
    }
    const event = await simulateNodeLimitAlert(target, metricKind);
    res.json({ event });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/alerts/history', async (_req, res) => {
  try {
    await clearAlertHistory();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/alerts/maintenance', async (req: AuthenticatedRequest, res) => {
  try {
    const durationMinutes = Number(req.body?.durationMinutes ?? 0);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    const config = await setMaintenanceMode({ durationMinutes, reason });
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: durationMinutes > 0 ? 'maintenance_start' : 'maintenance_end',
      description:
        durationMinutes > 0
          ? `Mengaktifkan Mode Maintenance selama ${Math.round(durationMinutes)} menit${
              reason ? ` (${reason.slice(0, 80)})` : ''
            }`
          : 'Menonaktifkan Mode Maintenance (notifikasi kembali aktif)',
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ config });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/alerts/digest/send', async (_req, res) => {
  try {
    const [nodes, monitors] = await Promise.all([listClusterNodes(), listUptimeMonitors()]);
    const event = await sendTelegramDigestNow(nodes, monitors);
    res.json({ event });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PWA Web Push Notification APIs
app.get('/api/alerts/push/status', async (_req, res) => {
  try {
    const status = await getPwaPushStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/alerts/push/status', async (req: AuthenticatedRequest, res) => {
  try {
    const enabled = Boolean(req.body?.enabled);
    const status = await setPwaPushEnabled(enabled);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'pwa_push_toggle',
      description: `${enabled ? 'Mengaktifkan' : 'Menonaktifkan'} pengiriman notifikasi PWA (Web Push)`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/alerts/push/subscribe', async (req: AuthenticatedRequest, res) => {
  try {
    const status = await registerPwaPushSubscription({
      subscription: req.body?.subscription,
      deviceLabel: req.body?.deviceLabel,
    });
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'pwa_push_subscribe',
      description: `Mendaftarkan perangkat PWA baru untuk notifikasi push (${typeof req.body?.deviceLabel === 'string' ? req.body.deviceLabel : 'Perangkat PWA'})`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/alerts/push/unsubscribe', async (req: AuthenticatedRequest, res) => {
  try {
    const status = await unregisterPwaPushSubscription({
      endpoint: typeof req.body?.endpoint === 'string' ? req.body.endpoint : undefined,
      id: typeof req.body?.id === 'string' ? req.body.id : undefined,
    });
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/alerts/push/test', async (req: AuthenticatedRequest, res) => {
  try {
    const event = await sendTestPwaNotification();
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'pwa_push_test',
      description: `Mengirim tes notifikasi Web Push ke seluruh perangkat PWA terdaftar`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ event });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Uptime Kuma-style Domain, SSL, TCP & DNS Monitoring APIs
app.get('/api/uptime/monitors', async (_req, res) => {
  try {
    const monitors = await listUptimeMonitors();
    res.json({ monitors });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/uptime/monitors', async (req: AuthenticatedRequest, res) => {
  try {
    const monitor = await createUptimeMonitor(req.body ?? {});
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'uptime_create',
      description: `Menambahkan monitor domain/SSL "${monitor.name}" (${monitor.target})`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.status(201).json({ monitor });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/uptime/monitors/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const monitor = await updateUptimeMonitor(req.params.id, req.body ?? {});
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'uptime_update',
      description: `Mengubah monitor domain/SSL "${monitor.name}" (${monitor.target})`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ monitor });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/uptime/monitors/:id/check', async (req, res) => {
  try {
    const monitor = await triggerUptimeCheck(req.params.id);
    res.json({ monitor });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/uptime/monitors/:id', async (req: AuthenticatedRequest, res) => {
  try {
    await deleteUptimeMonitor(req.params.id);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Panel Web jagAku',
      category: 'config',
      action: 'uptime_delete',
      description: `Menghapus monitor domain/SSL (ID: ${req.params.id})`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Docker Container APIs
app.get('/api/docker/containers', async (_req, res) => {
  try {
    const result = await listContainers();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/docker/containers', async (req: AuthenticatedRequest, res) => {
  try {
    const created = await createContainer(req.body ?? {}, getActor(req));
    res.status(201).json({ container: created });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/docker/containers/:id/action', async (req: AuthenticatedRequest, res) => {
  try {
    const action = req.body?.action as 'start' | 'stop' | 'restart' | 'pause' | 'unpause';
    if (!['start', 'stop', 'restart', 'pause', 'unpause'].includes(action)) {
      res.status(400).json({ error: 'Aksi container tidak valid' });
      return;
    }
    const updated = await performContainerAction(req.params.id, action, getActor(req));
    res.json({ container: updated });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/docker/containers/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const updated = await updateContainerConfig(req.params.id, req.body ?? {}, getActor(req));
    res.json({ container: updated });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/docker/containers/:id', async (req: AuthenticatedRequest, res) => {
  try {
    await deleteContainer(req.params.id, getActor(req));
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/docker/containers/:id/logs', async (req, res) => {
  try {
    const logs = await getContainerLogs(req.params.id);
    res.json({ logs });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// File Manager & Transfer APIs
function handleFileError(res: express.Response, err: unknown) {
  if (err instanceof PathAccessError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT') {
    res.status(404).json({ error: 'Berkas atau folder tidak ditemukan' });
    return;
  }
  if (code === 'EEXIST') {
    res.status(409).json({ error: 'Nama berkas atau folder sudah ada' });
    return;
  }
  res.status(500).json({ error: (err as Error).message });
}

app.get('/api/files/list', async (req, res) => {
  try {
    const targetPath = typeof req.query.path === 'string' ? req.query.path : '';
    const data = await listFiles(targetPath);
    res.json(data);
  } catch (err) {
    handleFileError(res, err);
  }
});

app.post('/api/files/mkdir', async (req: AuthenticatedRequest, res) => {
  try {
    const parentPath = typeof req.body?.path === 'string' ? req.body.path : '';
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const entry = await createFolder(parentPath, name);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'config',
      action: 'file_mkdir',
      description: `Membuat folder "${entry.path}" di File Manager`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.status(201).json({ entry });
  } catch (err) {
    handleFileError(res, err);
  }
});

app.post('/api/files/upload', upload.array('files', 20), async (req: AuthenticatedRequest, res) => {
  try {
    const targetDir = typeof req.body?.path === 'string' ? req.body.path : '';
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Tidak ada berkas yang diunggah' });
      return;
    }
    const saved = [];
    for (const file of files) {
      const entry = await saveUploadedFile(targetDir, file.originalname, file.buffer);
      saved.push(entry);
    }
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'config',
      action: 'file_upload',
      description: `Mengunggah ${saved.length} berkas (${saved.map((s) => s.name).slice(0, 3).join(', ')}) ke "${targetDir || '/'}"`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.status(201).json({ uploaded: saved });
  } catch (err) {
    handleFileError(res, err);
  }
});

app.post('/api/files/rename', async (req: AuthenticatedRequest, res) => {
  try {
    const targetPath = typeof req.body?.path === 'string' ? req.body.path : '';
    const newName = typeof req.body?.newName === 'string' ? req.body.newName : '';
    await renameEntry(targetPath, newName);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'config',
      action: 'file_rename',
      description: `Mengubah nama "${targetPath}" menjadi "${newName}" di File Manager`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true });
  } catch (err) {
    handleFileError(res, err);
  }
});

app.delete('/api/files/delete', async (req: AuthenticatedRequest, res) => {
  try {
    const targetPath = typeof req.query.path === 'string' ? req.query.path : '';
    await deleteEntry(targetPath);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'config',
      action: 'file_delete',
      description: `Menghapus "${targetPath}" di File Manager`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true });
  } catch (err) {
    handleFileError(res, err);
  }
});

app.get('/api/files/download', async (req, res) => {
  try {
    const targetPath = typeof req.query.path === 'string' ? req.query.path : '';
    const { absPath } = resolveConfinedPath(targetPath);
    const stat = await fs.stat(absPath);
    if (stat.isDirectory()) {
      res.status(400).json({ error: 'Tidak dapat mengunduh direktori secara langsung' });
      return;
    }
    res.download(absPath, path.basename(absPath));
  } catch (err) {
    handleFileError(res, err);
  }
});

app.get('/api/files/raw', async (req, res) => {
  try {
    const targetPath = typeof req.query.path === 'string' ? req.query.path : '';
    const { absPath } = resolveConfinedPath(targetPath);
    const stat = await fs.stat(absPath);
    if (stat.isDirectory()) {
      res.status(400).json({ error: 'Target adalah direktori' });
      return;
    }
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none';");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(absPath);
  } catch (err) {
    handleFileError(res, err);
  }
});

app.get('/api/files/preview', async (req, res) => {
  try {
    const targetPath = typeof req.query.path === 'string' ? req.query.path : '';
    const result = await readTextPreview(targetPath);
    res.json(result);
  } catch (err) {
    handleFileError(res, err);
  }
});

app.post('/api/files/save-text', async (req: AuthenticatedRequest, res) => {
  try {
    const targetPath = typeof req.body?.path === 'string' ? req.body.path : '';
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    await writeTextFile(targetPath, content);
    const actor = getActor(req);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'config',
      action: 'file_edit',
      description: `Menyimpan perubahan isi berkas "${targetPath}" di File Manager`,
      user: actor.user,
      sourceIp: actor.sourceIp,
    });
    res.json({ ok: true });
  } catch (err) {
    handleFileError(res, err);
  }
});

async function bootstrap() {
  await ensureStorageInitialized();
  await detectDockerSocket();
  startTelemetrySampler(getDockerMode);
  startClusterMonitor();
  startUptimeMonitor();
  startTelegramDigestScheduler(
    () => listClusterNodes(),
    () => listUptimeMonitors()
  );

  const httpServer = http.createServer(app);
  attachTerminalWebSocketServer(httpServer);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.on('error', (err) => {
    console.error('[jagaku] HTTP server error:', err);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`jagAku server running on http://0.0.0.0:${PORT}`);
  });

  const handleShutdownSignal = (sig: string) => {
    void Promise.race([
      notifyLocalServerShutdown(sig),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]).finally(() => {
      process.exit(0);
    });
  };
  process.once('SIGTERM', () => handleShutdownSignal('SIGTERM'));
  process.once('SIGINT', () => handleShutdownSignal('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[jagaku] Unhandled rejection:', reason);
});

bootstrap().catch((err) => {
  console.error('[jagaku] Fatal bootstrap error:', err);
  process.exit(1);
});

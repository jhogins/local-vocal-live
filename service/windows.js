'use strict';

// Windows auto-start: a Scheduled Task for the current user. It needs no
// administrator rights, has no time limit, ignores battery state, and checks
// every minute, so it also brings the supervisor back if that ever dies.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TASK_NAME = 'Live Captions Server';
const SYSTEM32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

const xml = (text) =>
  String(text).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
const psQuote = (text) => `'${String(text).replace(/'/g, "''")}'`;

function powershell(script) {
  const full = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;try{${script};exit 0}catch{[Console]::Error.Write($_.Exception.Message);exit 1}`;
  const result = spawnSync(
    path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(full, 'utf16le').toString('base64')],
    { encoding: 'utf8', windowsHide: true, timeout: 60000 }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || `PowerShell failed (${result.status})`).trim());
  return result.stdout.trim();
}

// conhost --headless runs Node without a console window ever appearing.
function launchCommand(appDir) {
  return {
    command: path.join(SYSTEM32, 'conhost.exe'),
    args: `--headless "${process.execPath}" "${path.join(appDir, 'service', 'supervisor.js')}"`,
  };
}

function taskXml(appDir, user, { atLogon = true } = {}) {
  const { command, args } = launchCommand(appDir);
  return `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Keeps the live captions web server running for phones on this network. Remove it with "npm run service:uninstall".</Description>
  </RegistrationInfo>
  <Triggers>
    ${atLogon ? `<LogonTrigger><Enabled>true</Enabled><UserId>${xml(user)}</UserId></LogonTrigger>` : ''}
    <TimeTrigger>
      <Repetition><Interval>PT1M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <StartBoundary>2020-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(command)}</Command>
      <Arguments>${xml(args)}</Arguments>
      <WorkingDirectory>${xml(appDir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>`;
}

const SCHEDULER = "$s=New-Object -ComObject Schedule.Service;$s.Connect();$f=$s.GetFolder('\\');";

function register(appDir) {
  const user = powershell('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
  const attempt = (atLogon) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-captions-'));
    const file = path.join(dir, 'task.xml');
    try {
      fs.writeFileSync(file, taskXml(appDir, user, { atLogon }));
      // 6 = create or update, 3 = run as the signed-in user without a stored password
      powershell(`${SCHEDULER}[void]$f.RegisterTask(${psQuote(TASK_NAME)},[IO.File]::ReadAllText(${psQuote(file)}),6,$null,$null,3)`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  try {
    attempt(true);
    return 'It starts when this Windows user signs in.';
  } catch (err) {
    if (!/denied|0x80070005/i.test(err.message)) throw err;
    // Some PCs reserve sign-in triggers for administrators.
    attempt(false);
    return 'It starts within a minute of this Windows user signing in.';
  }
}

function start() {
  powershell(`${SCHEDULER}[void]$f.GetTask(${psQuote(TASK_NAME)}).Run($null)`);
}

// Returns null when there is no task.
function query() {
  const out = powershell(
    `${SCHEDULER}$t=$null;try{$t=$f.GetTask(${psQuote(TASK_NAME)})}catch{};` +
      `if($t){@{enabled=$t.Enabled;action=$t.Definition.Actions.Item(1).Arguments}|ConvertTo-Json -Compress}`
  );
  return out ? JSON.parse(out) : null;
}

function unregister() {
  powershell(`${SCHEDULER}$f.DeleteTask(${psQuote(TASK_NAME)},0)`);
}

// ---------------------------------------------------------------- firewall (read only)

const PRIVATE = 2; // the firewall's number for the private network profile

function readFirewall() {
  return JSON.parse(
    powershell(`
$p=New-Object -ComObject HNetCfg.FwPolicy2
$rules=@($p.Rules|Where-Object{$_.Enabled -and $_.Direction -eq 1 -and ($_.Protocol -eq 6 -or $_.Protocol -eq 256)}|ForEach-Object{@{name=$_.Name;allow=($_.Action -eq 1);ports=[string]$_.LocalPorts;app=[string]$_.ApplicationName;service=[string]$_.ServiceName;profiles=$_.Profiles}})
$m=[Activator]::CreateInstance([Type]::GetTypeFromCLSID('DCB00C01-570F-4A9B-8D69-199FDBA5723B'))
$public=@($m.GetNetworks(1)|Where-Object{$_.GetCategory() -eq 0}|ForEach-Object{$_.GetName()})
@{on=$p.FirewallEnabled(${PRIVATE});blockAll=$p.BlockAllInboundTraffic(${PRIVATE});allowByDefault=($p.DefaultInboundAction(${PRIVATE}) -eq 1);rules=$rules;publicNetworks=$public}|ConvertTo-Json -Depth 4 -Compress`)
  );
}

function coversPort(ports, port) {
  if (!ports || ports === '*') return true;
  return ports.split(',').some((part) => {
    const [from, to = from] = part.split('-').map(Number);
    return port >= from && port <= to;
  });
}

function firewallCommand(port, nodePath) {
  return (
    `New-NetFirewallRule -DisplayName 'Live Captions (TCP ${port})' -Direction Inbound -Action Allow ` +
    `-Protocol TCP -LocalPort ${port} -Program ${psQuote(nodePath)} -Profile Private -RemoteAddress LocalSubnet`
  );
}

// What the firewall settings mean for phones, and what to run if they are blocked.
function explainFirewall(fw, port, nodePath) {
  const matches = fw.rules.filter(
    (r) =>
      r.profiles & PRIVATE &&
      !r.service &&
      coversPort(r.ports, port) &&
      (!r.app || r.app.toLowerCase() === nodePath.toLowerCase())
  );
  const hasAllow = fw.allowByDefault || matches.some((r) => r.allow);
  const blocking = [...new Set(matches.filter((r) => !r.allow).map((r) => r.name))];
  const notes = [];
  if (fw.on && fw.blockAll) {
    notes.push('Windows Firewall is set to block all incoming connections on private networks, so phones cannot connect.');
  }
  if (fw.on && blocking.length) {
    notes.push(
      'A firewall rule blocks Node.js, and a block always wins. To turn it off, run this in PowerShell opened as administrator:',
      ...blocking.map(
        (name) =>
          `  Get-NetFirewallRule -DisplayName ${psQuote(name)} | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Disable-NetFirewallRule`
      )
    );
  }
  if (fw.on && !hasAllow) {
    notes.push(
      `Windows Firewall does not let phones reach port ${port} yet. To allow it, only from this network and only while it is marked private, run this in PowerShell opened as administrator:`,
      `  ${firewallCommand(port, nodePath)}`
    );
  }
  for (const name of fw.publicNetworks) {
    notes.push(
      `The network "${name}" is set to Public in Windows, so a private-network rule does not apply to it. If you trust this network, change it to Private in Settings > Network & internet.`
    );
  }
  return { allowed: !notes.length, notes };
}

function firewall(port) {
  return explainFirewall(readFirewall(), port, process.execPath);
}

const limits =
  'It does not run before someone signs in, and stops if that user signs out. If this PC should serve captions after an unattended restart, set it to sign in automatically.';

module.exports = { register, start, query, unregister, firewall, explainFirewall, taskXml, launchCommand, limits };

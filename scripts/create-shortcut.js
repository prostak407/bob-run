'use strict';
/**
 * Создаёт ярлыки «RobRun Companion» (рабочий стол, меню «Пуск», папка проекта).
 * Ярлык запускает electron.exe напрямую — без окна консоли и без npm.
 *
 * Запуск:  npm run shortcut
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const ICO = path.join(ROOT, 'src', 'renderer', 'assets', 'icon.ico');
const NAME = 'RobRun Companion';

if (!fs.existsSync(ICO)) {
  try {
    require('./make-icon').build();
  } catch (err) {
    console.warn('Не удалось собрать icon.ico:', err.message);
  }
}
if (!fs.existsSync(EXE)) {
  console.error(`Не найден Electron: ${EXE}\nСначала выполните в папке проекта: npm install`);
  process.exit(1);
}

const ps = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$exe = $env:RR_EXE
$arg = $env:RR_ARGS
$wd = $env:RR_WORKDIR
$icon = $env:RR_ICON
$name = $env:RR_NAME
$dirs = @()
$desktop = [Environment]::GetFolderPath('Desktop')
if ($desktop) { $dirs += $desktop }
$programs = [Environment]::GetFolderPath('Programs')
if ($programs) { $dirs += $programs }
$dirs += $wd
$seen = @{}
foreach ($d in $dirs) {
  if (-not $d -or $seen.ContainsKey($d.ToLower())) { continue }
  $seen[$d.ToLower()] = $true
  $lnk = Join-Path $d ($name + '.lnk')
  try {
    $sh = New-Object -ComObject WScript.Shell
    $sc = $sh.CreateShortcut($lnk)
    $sc.TargetPath = $exe
    $sc.Arguments = $arg
    $sc.WorkingDirectory = $wd
    if (Test-Path $icon) { $sc.IconLocation = $icon + ',0' }
    $sc.Description = 'RobRun Companion - fan companion for ROB RUN'
    $sc.WindowStyle = 1
    $sc.Save()
    Write-Output ('OK ' + $lnk)
  } catch {
    Write-Output ('FAIL ' + $lnk + ' : ' + $_.Exception.Message)
  }
}
`;

const res = spawnSync(
  'powershell.exe',
  ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
  {
    env: {
      ...process.env,
      RR_EXE: EXE,
      RR_ARGS: `"${ROOT}"`,
      RR_WORKDIR: ROOT,
      RR_ICON: ICO,
      RR_NAME: NAME,
    },
    encoding: 'utf8',
    windowsHide: true,
  },
);
if (res.stdout) process.stdout.write(res.stdout);
if (res.stderr) process.stderr.write(res.stderr);
if (res.status !== 0) {
  console.error('Не удалось создать ярлыки (код ' + res.status + ')');
  process.exit(res.status || 1);
}
console.log('Готово. Теперь приложение запускается двойным кликом по ярлыку «RobRun Companion» (без консоли).');

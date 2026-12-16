/** 英文语言包 · 平台层（src/platform）：打开方式 / 系统菜单集成 / 安装引导。
 *  key 前缀 `plat.`；规范见 docs/i18n-搬运规范.md。
 */
export const plat = {
  // ---- Open with (shared by util.ts / linux.ts / win32.ts) ----
  'plat.launchFail': 'Failed to launch: {msg}',
  'plat.execEmpty': 'Exec is empty',
  'plat.openedDefault': 'Opened with the system default application: {rel}',
  'plat.openedWith': 'Opened with {app}: {rel}',
  'plat.openedInBrowser': 'Opened in the default browser: {rel}',
  'plat.openedChooser': 'Opened the system "Open with" chooser: {rel}',
  'plat.openUrlFail': '[svngit] Failed to open the browser ({cmd}): {msg}',

  // ---- Run script in terminal (shared by win32.ts / linux.ts) ----
  'plat.terminalOpened': 'Terminal opened',
  'plat.ranScript': 'Running in system terminal: {rel}',
  'plat.noBash': 'bash not found (Git for Windows is required to run .sh on Windows)',
  'plat.noTerminal': 'No terminal emulator found (you can set the $TERMINAL environment variable)',
  'plat.notScript': 'Unsupported file type (only .bat / .cmd / .sh)',
  'plat.winOnlyScript': 'Only .sh scripts can run on Linux (.bat / .cmd are Windows-only)',

  // ---- Run an executable directly (Linux: AppImage) ----
  'plat.ranExecutable': 'Launched: {rel}',
  'plat.notAppImage': 'Unsupported file type (only .AppImage)',
  'plat.notWinExecutable': 'Unsupported file type (only .exe / .msi / .bat / .cmd)',
  'plat.windowsOnlyExecutable': 'Only Windows can run .exe / .msi / .bat / .cmd files',
  'plat.appImageLinuxOnly': 'Running .AppImage is only supported on Linux',
  'plat.chmodFail': 'Failed to add executable permission: {msg}',

  // ---- System application menu integration (Linux: .desktop + hicolor icon) ----
  /** Value of the .desktop Name= field (app name shown in the system menu) */
  'plat.desktopName': 'svn-git Version Control',
  /** Value of the .desktop Comment= field (app description in the system menu) */
  'plat.desktopComment': 'SVN/Git status inspection and operations',
  'plat.installedMenu': 'Installed to the system application menu (takes effect after you log out and back in)',
  'plat.installedMenuNoIcon':
    'Installed to the system application menu (icon not found, the menu entry will use the default icon) (takes effect after you log out and back in)',
  'plat.installFail': 'Installation failed: {msg}',
  'plat.uninstalledMenu': 'Removed from the system application menu',
  'plat.uninstallFail': 'Uninstall failed: {msg}',
  'plat.winInstallHint': 'On Windows, use the installer (NSIS creates the Start Menu / desktop shortcuts automatically)',
  'plat.winUninstallHint': "On Windows, use the installer's uninstaller",

  // ---- Environment install guide (streamed to the UI log by envInstall) ----
  'plat.winEnvHint': 'Windows environment: run the following commands in a terminal as administrator:',
  'plat.winUacHint': '(A UAC prompt may appear during installation — click "Yes" to allow)',
  'plat.sudoTermOpened': 'The install command has been opened in a system terminal — enter your password there to complete',
  'plat.sudoTermCmd': 'Command: {cmd}',
  'plat.sudoTermDone': 'When done, return to the svngit page and click [Reload page]',
  'plat.trashFailed': 'Failed to move to Trash: {msg}',
  'plat.distroUnknown': 'Unknown distribution',
  'plat.sudoOk': 'Checking root privileges… ✓ available',
  'plat.sudoNeedPassword': 'Checking root privileges… ✗ password required (use the manual command below)',
  'plat.distro': 'Distribution: {name} ({manager})',
  'plat.installStart': 'Installing: {pkgs}…',
  'plat.installDone': '✅ Installation complete',
  'plat.installFailed': '❌ Installation failed (exit code {code})',
  // Windows environment install: mirror speed tests and download progress
  'plat.gitResolve': 'Fetching the latest Git for Windows version…',
  'plat.gitFound': 'Found installer: {name}',
  'plat.gitResolveFail': 'Could not fetch the latest Git for Windows version',
  'plat.mirrorProbing': 'Testing mirror speeds…',
  'plat.mirrorSpeed': 'Mirror {name}: {speed}',
  'plat.mirrorFail': 'Mirror {name}: unavailable or timed out',
  'plat.mirrorPicked': 'Using mirror: {name}',
  'plat.mirrorSwitch': 'Mirror {from} interrupted or too slow ({reason}); switching to {to}',
  'plat.downloadDone': 'Downloaded: {name} (from {mirror})',
  'plat.downloadFailed': 'Download failed: {msg}',
  'plat.svnResolve': 'Fetching the SlikSVN download URL…',
  'plat.svnResolveFail': 'Could not fetch the SlikSVN download URL',
  'plat.svnExtractFail': 'Failed to extract the SlikSVN installer',
};

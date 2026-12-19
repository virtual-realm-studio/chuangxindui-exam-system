param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][string]$AppHwnd,
  [int]$IntervalMs = 200
)

# 常驻巡检：把考试窗口之上的其他顶层窗口最小化，并持续把考试窗口顶到最前
$ErrorActionPreference = 'SilentlyContinue'

$nativeSource = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public class TopmostGuardNative
{
    public const int GW_HWNDNEXT = 2;
    public const int GW_HWNDPREV = 3;
    public const int GW_OWNER = 4;
    public const int GA_ROOTOWNER = 3;
    public const int SW_MINIMIZE = 6;
    public const int SW_RESTORE = 9;
    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_TOPMOST = 0x8;
    public const uint SWP_NOSIZE = 0x1;
    public const uint SWP_NOMOVE = 0x2;
    public const uint SWP_NOACTIVATE = 0x10;
    public const uint SWP_SHOWWINDOW = 0x40;
    public const uint SWP_NOOWNERZORDER = 0x200;
    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, int uCmd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetTopWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetAncestor(IntPtr hWnd, int gaFlags);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
    public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int vKey);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder exeName, ref uint size);

    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr handle);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    // 低层键盘钩子：专注模式下拦截 Alt+Tab、Win、Alt+F4、Ctrl+Esc / Alt+Esc
    public const int WH_KEYBOARD_LL = 13;
    public const int WM_KEYDOWN = 0x100;
    public const int WM_KEYUP = 0x101;
    public const int WM_SYSKEYDOWN = 0x104;
    public const int WM_SYSKEYUP = 0x105;
    public const uint LLKHF_ALTDOWN = 0x20;

    [StructLayout(LayoutKind.Sequential)]
    public struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

    public delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll")]
    public static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    public static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    public static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    public static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr GetModuleHandle(string lpModuleName);

    public static IntPtr GuardHwnd = IntPtr.Zero;
    public static IntPtr HookHandle = IntPtr.Zero;
    public static LowLevelKeyboardProc HookDelegate = null;

    private static bool IsKeyPressed(int vk)
    {
        return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    private static IntPtr KeyboardHookProc(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            int msg = wParam.ToInt32();
            bool isKeyDown = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            bool isKeyUp = msg == WM_KEYUP || msg == WM_SYSKEYUP;
            if (isKeyDown || isKeyUp)
            {
                try
                {
                    // 仅在考试窗口本身位于前台时拦截，应用自身弹窗与其他程序不受影响
                    if (GetForegroundWindow() == GuardHwnd)
                    {
                        KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
                        int vk = (int)info.vkCode;
                        bool altDown = (info.flags & LLKHF_ALTDOWN) != 0 || IsKeyPressed(0x12);
                        bool ctrlDown = IsKeyPressed(0x11);
                        bool shiftDown = IsKeyPressed(0x10);

                        // 放行组织者应急退出组合键 Ctrl+Alt+Shift+Q
                        bool emergencyCombo = vk == 0x51 && ctrlDown && altDown && shiftDown;
                        if (!emergencyCombo)
                        {
                            if (vk == 0x5B || vk == 0x5C)
                            {
                                return (IntPtr)1;
                            }
                            if (vk == 0x09 && altDown)
                            {
                                return (IntPtr)1;
                            }
                            if (vk == 0x73 && altDown)
                            {
                                return (IntPtr)1;
                            }
                            if (vk == 0x1B && (ctrlDown || altDown))
                            {
                                return (IntPtr)1;
                            }
                        }
                    }
                }
                catch
                {
                }
            }
        }
        return CallNextHookEx(HookHandle, nCode, wParam, lParam);
    }

    public static bool InstallKeyboardGuard(IntPtr appHwnd)
    {
        GuardHwnd = appHwnd;
        if (HookHandle != IntPtr.Zero)
        {
            return true;
        }
        HookDelegate = new LowLevelKeyboardProc(KeyboardHookProc);
        System.Threading.ManualResetEventSlim ready = new System.Threading.ManualResetEventSlim(false);
        // 低层键盘钩子必须与消息循环运行在同一线程，否则回调无法送达
        System.Threading.Thread hookThread = new System.Threading.Thread(() =>
        {
            IntPtr hMod = GetModuleHandle(null);
            HookHandle = SetWindowsHookEx(WH_KEYBOARD_LL, HookDelegate, hMod, 0);
            ready.Set();
            if (HookHandle == IntPtr.Zero)
            {
                return;
            }
            MSG message;
            while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0)
            {
                TranslateMessage(ref message);
                DispatchMessage(ref message);
            }
        });
        hookThread.IsBackground = true;
        hookThread.Start();
        ready.Wait(1500);
        return HookHandle != IntPtr.Zero;
    }

    public static bool IsKeyDown(int vk)
    {
        return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    // 对 AppContainer 进程（如 SearchHost）同样有效，Get-Process 在部分环境下会失败
    public static string GetProcessName(uint processId)
    {
        const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
        if (handle == IntPtr.Zero)
        {
            return null;
        }
        try
        {
            uint size = 1024;
            StringBuilder builder = new StringBuilder(1024);
            if (!QueryFullProcessImageName(handle, 0, builder, ref size))
            {
                return null;
            }
            string path = builder.ToString();
            int index = path.LastIndexOf('\\');
            string name = index >= 0 ? path.Substring(index + 1) : path;
            if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                name = name.Substring(0, name.Length - 4);
            }
            return name;
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    public static void PressKey(ushort vk)
    {
        keybd_event((byte)vk, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(40);
        keybd_event((byte)vk, 0, 2, UIntPtr.Zero);
    }
}
'@

if (-not ('TopmostGuardNative' -as [type])) {
  try {
    Add-Type -TypeDefinition $nativeSource -Language CSharp
  } catch {
    exit 0
  }
}

try {
  $app = [IntPtr][Int64]$AppHwnd
} catch {
  exit 0
}

if (-not [TopmostGuardNative]::IsWindow($app)) {
  exit 0
}

# 安装低层键盘钩子（失败时仅缺少系统级按键拦截，置顶巡检继续运行）
try {
  [void][TopmostGuardNative]::InstallKeyboardGuard($app)
} catch {
}

# 排除表：输入法候选窗、任务栏、桌面、系统外壳等
$excludedClasses = @(
  'IME',
  'MSCTFIME UI',
  'Default IME',
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'ShellUXFrameWindowClass',
  'Progman',
  'WorkerW',
  'NotifyIconOverflowWindow',
  'TaskListThumbnailWnd',
  'Windows.UI.Core.CoreWindow',
  'XamlExplorerHostIslandWindow',
  'TopLevelWindowForOverflowXamlIsland',
  'MultitaskingViewFrame',
  'ForegroundStaging'
)

$excludedClassFragments = @('SoPY', 'Sogou', 'QQPY', 'BaiduIME')

$excludedProcesses = @(
  'TextInputHost',
  'ChsIME',
  'SogouInput',
  'SogouCloud',
  'QQPinyin',
  'BaiduPinyin',
  'BDPinyin',
  'IflyIME',
  'ShellExperienceHost',
  'StartMenuExperienceHost',
  'SearchHost',
  'ShellHost'
)

# 进程名缓存，避免每轮重复查询
$procNameCache = @{}

function Get-CachedProcessName {
  param([int]$ProcessId)

  if ($procNameCache.ContainsKey($ProcessId)) {
    return $procNameCache[$ProcessId]
  }

  $name = $null
  try {
    $name = [TopmostGuardNative]::GetProcessName([uint32]$ProcessId)
  } catch {
    $name = $null
  }

  if ($null -eq $name) {
    try {
      $name = (Get-Process -Id $ProcessId -ErrorAction Stop).ProcessName
    } catch {
      $name = $null
    }
  }

  # 查询失败（进程刚启动或权限不足）不写入缓存，避免之后永久跳过该系统界面
  if ($null -ne $name) {
    $procNameCache[$ProcessId] = $name
  }
  return $name
}

function Get-WindowClassName {
  param([IntPtr]$Handle)

  $builder = New-Object System.Text.StringBuilder 256
  $length = 0
  try {
    $length = [TopmostGuardNative]::GetClassName($Handle, $builder, $builder.Capacity)
  } catch {
    return ''
  }
  if ($length -le 0) {
    return ''
  }
  return $builder.ToString()
}

function Test-ExcludedWindow {
  param(
    [IntPtr]$Handle,
    [int]$WindowProcessId,
    [string]$ClassName
  )

  foreach ($item in $excludedClasses) {
    if ([string]::Equals($item, $ClassName, [System.StringComparison]::OrdinalIgnoreCase)) {
      return $true
    }
  }

  foreach ($fragment in $excludedClassFragments) {
    if ($ClassName.IndexOf($fragment, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return $true
    }
  }

  $procName = Get-CachedProcessName -ProcessId $WindowProcessId
  if ($null -ne $procName) {
    foreach ($item in $excludedProcesses) {
      if ([string]::Equals($item, $procName, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $true
      }
    }
  }

  return $false
}

# 判断窗口是否属于考试系统自身（同进程或所有者链指向考试窗口），自身窗口不顶掉、不抢焦点
function Test-OwnWindow {
  param([IntPtr]$Handle)

  if ($Handle -eq [IntPtr]::Zero) {
    return $false
  }
  if ($Handle -eq $app) {
    return $true
  }

  $windowProcessId = [uint32]0
  [void][TopmostGuardNative]::GetWindowThreadProcessId($Handle, [ref]$windowProcessId)
  if ([int]$windowProcessId -eq $AppPid) {
    return $true
  }

  $rootOwner = [TopmostGuardNative]::GetAncestor($Handle, [TopmostGuardNative]::GA_ROOTOWNER)
  if ($rootOwner -ne [IntPtr]::Zero -and $rootOwner -eq $app) {
    return $true
  }

  return $false
}

# 取 Z 序最上方的自身弹窗（alert/confirm、文件选择、打印、window.open 子窗口等）
function Get-TopOwnPopup {
  $handle = [TopmostGuardNative]::GetTopWindow([IntPtr]::Zero)
  $walkCount = 0
  while ($handle -ne [IntPtr]::Zero -and $walkCount -lt 512) {
    if ($handle -ne $app) {
      if ([TopmostGuardNative]::IsWindowVisible($handle) -and
          (-not [TopmostGuardNative]::IsIconic($handle)) -and
          ([TopmostGuardNative]::GetWindowTextLength($handle) -gt 0) -and
          (Test-OwnWindow -Handle $handle)) {
        return $handle
      }
    }
    $handle = [TopmostGuardNative]::GetWindow($handle, [TopmostGuardNative]::GW_HWNDNEXT)
    $walkCount++
  }
  return [IntPtr]::Zero
}

function Test-DialogWindow {
  param([IntPtr]$Handle)

  $className = Get-WindowClassName -Handle $Handle
  return [string]::Equals($className, '#32770', [System.StringComparison]::OrdinalIgnoreCase)
}

function Focus-Window {
  param([IntPtr]$Target)

  $foreground = [TopmostGuardNative]::GetForegroundWindow()
  if ($foreground -eq $Target) {
    return
  }

  $foregroundProcessId = [uint32]0
  $foregroundThreadId = [TopmostGuardNative]::GetWindowThreadProcessId($foreground, [ref]$foregroundProcessId)
  $currentThreadId = [TopmostGuardNative]::GetCurrentThreadId()
  $attached = $false
  try {
    if ($foregroundThreadId -ne 0 -and $foregroundThreadId -ne $currentThreadId) {
      $attached = [TopmostGuardNative]::AttachThreadInput($currentThreadId, $foregroundThreadId, $true)
    }
    [void][TopmostGuardNative]::SetForegroundWindow($Target)
    [void][TopmostGuardNative]::BringWindowToTop($Target)
  } catch {
  } finally {
    if ($attached) {
      try {
        [void][TopmostGuardNative]::AttachThreadInput($currentThreadId, $foregroundThreadId, $false)
      } catch {
      }
    }
  }
}

$script:lastShellActionTick = 0
$script:shellActionCooldownMs = 400

function Get-WindowTitle {
  param([IntPtr]$Handle)

  $builder = New-Object System.Text.StringBuilder 512
  $length = 0
  try {
    $length = [TopmostGuardNative]::GetWindowText($Handle, $builder, $builder.Capacity)
  } catch {
    return ''
  }
  if ($length -le 0) {
    return ''
  }
  return $builder.ToString()
}

function Test-TitleContains {
  param(
    [string]$Title,
    [string]$Pattern
  )

  if ([string]::IsNullOrEmpty($Title)) {
    return $false
  }
  return $Title.IndexOf($Pattern, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
}

# 识别 Windows 外壳系统界面：开始菜单、搜索界面、任务视图
# 只以前台窗口判定：常驻的任务栏搜索框等窗口虽然可见，但不代表界面处于打开状态
function Get-SystemShellSurface {
  $foreground = [TopmostGuardNative]::GetForegroundWindow()
  if ($foreground -eq [IntPtr]::Zero) {
    return $null
  }

  $surfaceProcessId = [uint32]0
  [void][TopmostGuardNative]::GetWindowThreadProcessId($foreground, [ref]$surfaceProcessId)
  if ($surfaceProcessId -eq 0) {
    return $null
  }

  $procName = Get-CachedProcessName -ProcessId ([int]$surfaceProcessId)
  if ($null -eq $procName) {
    return $null
  }

  $className = Get-WindowClassName -Handle $foreground

  # 开始菜单：StartMenuExperienceHost
  if ([string]::Equals($procName, 'StartMenuExperienceHost', [System.StringComparison]::OrdinalIgnoreCase)) {
    return [pscustomobject]@{ Kind = 'start'; Handle = $foreground; ProcessId = [int]$surfaceProcessId; CloseWithWin = $true }
  }

  # 搜索界面：SearchHost 对 Esc 不响应，需 Win 键收回；
  # ShellHost（任务栏搜索框 / Win+S 面板）用 Esc 关闭，避免补发 Win 反而重新展开
  if ([string]::Equals($procName, 'SearchHost', [System.StringComparison]::OrdinalIgnoreCase)) {
    return [pscustomobject]@{ Kind = 'search'; Handle = $foreground; ProcessId = [int]$surfaceProcessId; CloseWithWin = $true }
  }
  if ([string]::Equals($procName, 'ShellHost', [System.StringComparison]::OrdinalIgnoreCase) -or
      [string]::Equals($className, 'ShellUXFrameWindowClass', [System.StringComparison]::OrdinalIgnoreCase)) {
    return [pscustomobject]@{ Kind = 'search'; Handle = $foreground; ProcessId = [int]$surfaceProcessId; CloseWithWin = $false }
  }

  # 任务视图：explorer 的 XamlExplorerHostIslandWindow，标题“任务视图”
  $title = Get-WindowTitle -Handle $foreground
  if ([string]::Equals($className, 'MultitaskingViewFrame', [System.StringComparison]::OrdinalIgnoreCase) -or
      (Test-TitleContains -Title $title -Pattern '任务视图') -or
      (Test-TitleContains -Title $title -Pattern 'Task View')) {
    return [pscustomobject]@{ Kind = 'taskview'; Handle = $foreground; ProcessId = [int]$surfaceProcessId; CloseWithWin = $false }
  }

  return $null
}

function Invoke-SystemShellSurfaceAction {
  param($Surface)

  $now = [Environment]::TickCount
  if (($now - $script:lastShellActionTick) -lt $script:shellActionCooldownMs) {
    return
  }

  # 开始菜单与 SearchHost 搜索界面用 Win 键收回，其余用 Esc 关闭
  $virtualKey = 0x1B
  if ($Surface.CloseWithWin) {
    $virtualKey = 0x5B
  }

  # 界面刚弹出时首个按键可能被吞掉，单次动作内最多尝试 3 次，每次发送后立即复检
  $attempt = 0
  while ($attempt -lt 3) {
    [TopmostGuardNative]::PressKey([uint16]$virtualKey)
    $attempt++
    Start-Sleep -Milliseconds 150

    $current = Get-SystemShellSurface
    if ($null -eq $current -or $current.Kind -ne $Surface.Kind) {
      $script:lastShellActionTick = [Environment]::TickCount
      return
    }
  }

  $script:lastShellActionTick = [Environment]::TickCount
  Focus-Window -Target $app
}

# 主循环
while ($true) {
  try {
    if (-not [TopmostGuardNative]::IsWindow($app)) {
      break
    }

    # 收集 Z 序中位于考试窗口之上的顶层窗口（含前台窗口）
    $candidates = New-Object System.Collections.Generic.List[System.IntPtr]
    $current = [TopmostGuardNative]::GetWindow($app, [TopmostGuardNative]::GW_HWNDPREV)
    $walkCount = 0
    while ($current -ne [IntPtr]::Zero -and $walkCount -lt 256) {
      $candidates.Add($current)
      $current = [TopmostGuardNative]::GetWindow($current, [TopmostGuardNative]::GW_HWNDPREV)
      $walkCount++
    }

    # 非置顶窗口虽然在 Z 序上位于考试窗口之下，但被点击后仍会成为前台窗口，需要一并顶掉
    $currentForeground = [TopmostGuardNative]::GetForegroundWindow()
    if ($currentForeground -ne [IntPtr]::Zero -and $currentForeground -ne $app -and -not $candidates.Contains($currentForeground)) {
      $candidates.Add($currentForeground)
    }

    # 考试系统自身弹窗（alert/confirm、系统对话框、内部子窗口）不顶掉，需保持在考试窗口之上
    $ownPopup = Get-TopOwnPopup

    # 全屏考试态：收回开始菜单、搜索界面、任务视图等系统界面；自身弹窗期间不干预，避免抢走弹窗焦点
    $shellSurface = $null
    if ($ownPopup -eq [IntPtr]::Zero) {
      $shellSurface = Get-SystemShellSurface
    }

    if ($null -ne $shellSurface) {
      Invoke-SystemShellSurfaceAction -Surface $shellSurface
    }

    $guardApplied = $false
    foreach ($target in $candidates) {
      try {
        if (-not [TopmostGuardNative]::IsWindowVisible($target)) {
          continue
        }
        if ([TopmostGuardNative]::IsIconic($target)) {
          continue
        }
        if ([TopmostGuardNative]::GetWindowTextLength($target) -le 0) {
          continue
        }
        if (Test-OwnWindow -Handle $target) {
          continue
        }

        $targetProcessId = [uint32]0
        $targetThreadId = [TopmostGuardNative]::GetWindowThreadProcessId($target, [ref]$targetProcessId)
        if ($targetThreadId -eq 0) {
          continue
        }

        $targetClass = Get-WindowClassName -Handle $target
        if (Test-ExcludedWindow -Handle $target -WindowProcessId ([int]$targetProcessId) -ClassName $targetClass) {
          continue
        }

        # 先取消置顶，再最小化
        $exStyle = 0
        try {
          $exStyle = [TopmostGuardNative]::GetWindowLong($target, [TopmostGuardNative]::GWL_EXSTYLE)
        } catch {
          $exStyle = 0
        }
        if (($exStyle -band [TopmostGuardNative]::WS_EX_TOPMOST) -ne 0) {
          $clearFlags = [TopmostGuardNative]::SWP_NOMOVE -bor [TopmostGuardNative]::SWP_NOSIZE -bor [TopmostGuardNative]::SWP_NOACTIVATE -bor [TopmostGuardNative]::SWP_NOOWNERZORDER
          [void][TopmostGuardNative]::SetWindowPos($target, [TopmostGuardNative]::HWND_NOTOPMOST, 0, 0, 0, 0, $clearFlags)
        }

        [void][TopmostGuardNative]::ShowWindow($target, [TopmostGuardNative]::SW_MINIMIZE)
        $guardApplied = $true
      } catch {
        # 单个窗口处理失败不影响整体巡检
      }
    }

    # 确保考试窗口保持置顶、非最小化并位于前台
    try {
      if ([TopmostGuardNative]::IsIconic($app)) {
        [void][TopmostGuardNative]::ShowWindow($app, [TopmostGuardNative]::SW_RESTORE)
        $guardApplied = $true
      }

      $foregroundNow = [TopmostGuardNative]::GetForegroundWindow()
      $appExStyle = [TopmostGuardNative]::GetWindowLong($app, [TopmostGuardNative]::GWL_EXSTYLE)
      $appIsTopmost = (($appExStyle -band [TopmostGuardNative]::WS_EX_TOPMOST) -ne 0)
      $topFlags = [TopmostGuardNative]::SWP_NOMOVE -bor [TopmostGuardNative]::SWP_NOSIZE -bor [TopmostGuardNative]::SWP_NOACTIVATE -bor [TopmostGuardNative]::SWP_SHOWWINDOW -bor [TopmostGuardNative]::SWP_NOOWNERZORDER

      if ($ownPopup -ne [IntPtr]::Zero) {
        # 自身弹窗期间：只保证弹窗置顶，不把考试窗口抬到弹窗之上
        if (-not $appIsTopmost) {
          [void][TopmostGuardNative]::SetWindowPos($app, [TopmostGuardNative]::HWND_TOPMOST, 0, 0, 0, 0, $topFlags)
        }
        [void][TopmostGuardNative]::SetWindowPos($ownPopup, [TopmostGuardNative]::HWND_TOPMOST, 0, 0, 0, 0, $topFlags)
      } elseif ($guardApplied -or (-not $appIsTopmost) -or ($foregroundNow -ne $app)) {
        # 仅在确实顶掉过窗口、窗口丢失置顶或失去焦点时才重新置顶，避免遮挡未被处理的输入法候选框
        [void][TopmostGuardNative]::SetWindowPos($app, [TopmostGuardNative]::HWND_TOPMOST, 0, 0, 0, 0, $topFlags)
      }
    } catch {
    }

    try {
      $foreground = [TopmostGuardNative]::GetForegroundWindow()
      if ($ownPopup -ne [IntPtr]::Zero) {
        # 模态系统对话框（如 alert/confirm、文件选择）需要持续保持前台，否则页面会像卡死
        if (Test-DialogWindow -Handle $ownPopup) {
          Focus-Window -Target $ownPopup
        } elseif ($foreground -ne $app -and -not (Test-OwnWindow -Handle $foreground)) {
          Focus-Window -Target $app
        }
      } elseif ($foreground -ne $app) {
        Focus-Window -Target $app
      }
    } catch {
    }

    Start-Sleep -Milliseconds $IntervalMs
  } catch {
    try {
      Start-Sleep -Milliseconds $IntervalMs
    } catch {
    }
  }
}

exit 0

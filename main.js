const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const { exec, execFile, spawn } = require('child_process')
const os = require('os')
const http = require('http')

const memoryPath = path.join(app.getPath('userData'), 'sevo_memory.json')

function loadMemory() {
  try {
    if (fs.existsSync(memoryPath)) {
      return JSON.parse(fs.readFileSync(memoryPath, 'utf8'))
    }
  } catch(e) {}
  return []
}

function saveMemory(data) {
  try {
    fs.writeFileSync(memoryPath, JSON.stringify(data), 'utf8')
  } catch(e) {}
}

ipcMain.handle('load-memory', () => loadMemory())
ipcMain.handle('save-memory', (event, data) => saveMemory(data))

// ── APPROVED PC ACTIONS (strict allowlist) ────────────────
const APPROVED_FOLDERS = Object.assign(Object.create(null), {
  downloads: () => app.getPath('downloads'),
  desktop: () => app.getPath('desktop'),
  documents: () => app.getPath('documents'),
  project: () => 'D:\\MyAssistant',
})

function findFirstExisting(candidates) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p
  }
  return null
}

function getApprovedApps() {
  const localAppData = process.env.LOCALAPPDATA || ''
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  return Object.assign(Object.create(null), {
    notepad: { exe: 'notepad.exe', args: [] },
    calculator: { exe: 'calc.exe', args: [] },
    explorer: { exe: 'explorer.exe', args: [] },
    task_manager: { exe: 'taskmgr.exe', args: [] },
    vscode: {
      exe: findFirstExisting([
        path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe'),
        path.join(programFiles, 'Microsoft VS Code', 'Code.exe'),
        path.join(programFilesX86, 'Microsoft VS Code', 'Code.exe'),
      ]),
      args: [APPROVED_FOLDERS.project()],
    },
    chrome: {
      exe: findFirstExisting([
        path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ]),
      args: [],
    },
  })
}

function spawnDetached(exe, args = []) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (!settled) {
        settled = true
        resolve(result)
      }
    }
    try {
      const child = spawn(exe, args, {
        detached: true,
        stdio: 'ignore',
        shell: false,
      })
      child.once('error', (err) => finish({ success: false, error: err.message }))
      child.once('spawn', () => {
        child.unref()
        finish({ success: true })
      })
    } catch (err) {
      finish({ success: false, error: err.message })
    }
  })
}

function runExecFile(file, args = [], extraEnv = null) {
  return new Promise((resolve) => {
    const options = { shell: false, windowsHide: true }
    if (extraEnv) options.env = { ...process.env, ...extraEnv }
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        resolve({ success: false, error: (stderr || stdout || error.message).trim() })
      } else {
        resolve({ success: true, output: (stdout || '').trim() })
      }
    })
  })
}

const VOLUME_SCRIPTS = Object.assign(Object.create(null), {
  up: '$wsh = New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $wsh.SendKeys([char]175) }',
  down: '$wsh = New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $wsh.SendKeys([char]174) }',
  mute: '(New-Object -ComObject WScript.Shell).SendKeys([char]173)',
})

const BROWSER_ACTION_SCRIPTS = Object.assign(Object.create(null), {
  new_tab: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^t')",
  close_tab: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^w')",
  next_tab: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^{TAB}')",
  prev_tab: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^+{TAB}')",
  tab_1: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^1')",
  tab_2: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^2')",
  tab_3: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^3')",
  scroll_down: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys(' ')",
  scroll_up: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('+{ }')",
  scroll_top: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^{HOME}')",
  scroll_bottom: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 200; $wsh.SendKeys('^{END}')",
  focus: "$wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome')",
  toggle_video: "$q = [char]34; $sig = 'public struct RECT { public int Left; public int Top; public int Right; public int Bottom; } [DllImport(' + $q + 'user32.dll' + $q + ')] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect); [DllImport(' + $q + 'user32.dll' + $q + ')] public static extern IntPtr GetForegroundWindow(); [DllImport(' + $q + 'user32.dll' + $q + ')] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);'; Add-Type -MemberDefinition $sig -Name Win32Click -Namespace SevoNative; Add-Type -AssemblyName System.Windows.Forms; $wsh = New-Object -ComObject WScript.Shell; $wsh.AppActivate('chrome'); Start-Sleep -Milliseconds 300; $hwnd = [SevoNative.Win32Click]::GetForegroundWindow(); $rect = New-Object SevoNative.Win32Click+RECT; [SevoNative.Win32Click]::GetWindowRect($hwnd, [ref]$rect); $centerX = [int](($rect.Left + $rect.Right) / 2); $centerY = [int](($rect.Top + $rect.Bottom) / 2); [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($centerX, $centerY); [SevoNative.Win32Click]::mouse_event(0x0002, 0, 0, 0, 0); Start-Sleep -Milliseconds 50; [SevoNative.Win32Click]::mouse_event(0x0004, 0, 0, 0, 0)",
})

const FOCUSABLE_APPS = Object.assign(Object.create(null), {
  chrome: 'chrome',
  code: 'code',
  notepad: 'notepad',
  explorer: 'explorer',
  taskmgr: 'taskmgr',
  calc: 'calc',
  WhatsApp: 'WhatsApp',
  Spotify: 'Spotify',
})

const FOCUS_APP_SCRIPT = '$p = Get-Process $env:SEVO_FOCUS_APP -ErrorAction SilentlyContinue; if ($p) { Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id) }'
const BATTERY_SCRIPT = '(Get-WmiObject Win32_Battery).EstimatedChargeRemaining'
const SCREENSHOT_SCRIPT = 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::PrimaryScreen | ForEach-Object { $bitmap = New-Object System.Drawing.Bitmap($_.Bounds.Width, $_.Bounds.Height); $graphics = [System.Drawing.Graphics]::FromImage($bitmap); $graphics.CopyFromScreen($_.Bounds.Location, [System.Drawing.Point]::Empty, $_.Bounds.Size); $bitmap.Save($env:SEVO_SCREENSHOT_PATH) }'

async function confirmAction({ title, message, detail, confirmLabel }) {
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
  const { response } = await dialog.showMessageBox(parent, {
    type: 'warning',
    title,
    message,
    detail,
    buttons: ['Cancel', confirmLabel],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  return response === 1
}
const ALLOWED_FILE_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json'])
const MAX_FILE_BYTES = 1024 * 1024 // 1 MB
const RESERVED_WINDOWS_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new Error('URL must be a string.')
  }
  const trimmed = rawUrl.trim()
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new Error('URL is empty or contains invalid characters.')
  }
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch (_) {
    throw new Error('Invalid URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked URL scheme "${parsed.protocol}" — only http and https are allowed.`)
  }
  return parsed.toString()
}

function validateDesktopFilename(rawFilename) {
  if (typeof rawFilename !== 'string') {
    throw new Error('Filename must be a string.')
  }
  const filename = rawFilename.trim()
  if (!filename || filename.length > 120) {
    throw new Error('Filename must be 1 to 120 characters.')
  }
  if (/[\u0000-\u001F\u007F]/.test(filename)) {
    throw new Error('Filename contains control characters.')
  }
  if (/[<>:"/\\|?*]/.test(filename) || filename.includes('..') || filename !== path.basename(filename)) {
    throw new Error('Filename must be a plain name without paths or special characters.')
  }
  if (filename.endsWith('.') || filename.endsWith(' ')) {
    throw new Error('Filename cannot end with a dot or space.')
  }
  if (RESERVED_WINDOWS_NAMES.test(filename)) {
    throw new Error('Filename is a reserved Windows name.')
  }
  const ext = path.extname(filename).toLowerCase()
  const stem = path.basename(filename, path.extname(filename))
  if (!stem || !ALLOWED_FILE_EXTENSIONS.has(ext)) {
    throw new Error('Allowed file types are: .txt, .md, .csv, .json.')
  }
  return filename
}

function resolveContainedDesktopFile(filename) {
  const realDesktop = fs.realpathSync(app.getPath('desktop'))
  const basePrefix = (realDesktop.endsWith(path.sep) ? realDesktop : realDesktop + path.sep).toLowerCase()
  const targetPath = path.resolve(realDesktop, filename)
  if (!targetPath.toLowerCase().startsWith(basePrefix)) {
    throw new Error('Blocked path outside Desktop.')
  }
  let exists = false
  try {
    const stat = fs.lstatSync(targetPath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('Target path is not a regular file.')
    }
    exists = true
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  return { targetPath, exists }
}

const ACTION_HANDLERS = Object.assign(Object.create(null), {
  'browser.open_url': async (args) => {
    if (!isPlainObject(args)) {
      return { success: false, error: 'Invalid arguments for browser.open_url.' }
    }
    const safeUrl = validateHttpUrl(args.url)
    await shell.openExternal(safeUrl)
    return { success: true, output: safeUrl }
  },

  'file.create': async (args) => {
    if (!isPlainObject(args)) {
      return { success: false, error: 'Invalid arguments for file.create.' }
    }
    const filename = validateDesktopFilename(args.filename)
    const content = args.content === undefined ? '' : args.content
    if (typeof content !== 'string') {
      return { success: false, error: 'File content must be a string.' }
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      return { success: false, error: 'File content exceeds the 1 MB limit.' }
    }
    const { targetPath, exists } = resolveContainedDesktopFile(filename)
    if (exists) {
      const confirmed = await confirmAction({
        title: 'Confirm Overwrite',
        message: `"${filename}" already exists on your Desktop.`,
        detail: 'Do you want to overwrite it?',
        confirmLabel: 'Overwrite',
      })
      if (!confirmed) {
        return { success: false, cancelled: true, error: `Overwrite cancelled for "${filename}".` }
      }
    }
    fs.writeFileSync(targetPath, content, 'utf8')
    return { success: true, output: filename }
  },

  'app.open': async (args) => {
    if (!isPlainObject(args) || typeof args.app !== 'string') {
      return { success: false, error: 'Invalid arguments for app.open.' }
    }
    const apps = getApprovedApps()
    const entry = apps[args.app]
    if (!entry) {
      return { success: false, error: `App "${args.app}" is not allowed.` }
    }
    if (!entry.exe) {
      return { success: false, error: `Could not find "${args.app}" at standard install locations.` }
    }
    const result = await spawnDetached(entry.exe, entry.args)
    if (!result.success) return { success: false, error: `Could not open "${args.app}": ${result.error}` }
    return { success: true, output: args.app }
  },

  'folder.open': async (args) => {
    if (!isPlainObject(args) || typeof args.folder !== 'string') {
      return { success: false, error: 'Invalid arguments for folder.open.' }
    }
    const resolveFolder = APPROVED_FOLDERS[args.folder]
    if (!resolveFolder) {
      return { success: false, error: `Folder "${args.folder}" is not allowed.` }
    }
    const realPath = fs.realpathSync(resolveFolder())
    if (!fs.statSync(realPath).isDirectory()) {
      return { success: false, error: `Approved folder "${args.folder}" is not a directory.` }
    }
    const openError = await shell.openPath(realPath)
    if (openError) return { success: false, error: openError }
    return { success: true, output: args.folder }
  },

  'power.shutdown': async () => {
    const confirmed = await confirmAction({
      title: 'Confirm Shutdown',
      message: 'Shut down your PC in 30 seconds?',
      detail: 'Click Cancel to keep your PC running.',
      confirmLabel: 'Shut down',
    })
    if (!confirmed) {
      return { success: false, cancelled: true, error: 'Shutdown cancelled.' }
    }
    return await runExecFile('shutdown.exe', ['/s', '/t', '30'])
  },

  'power.restart': async () => {
    const confirmed = await confirmAction({
      title: 'Confirm Restart',
      message: 'Restart your PC in 30 seconds?',
      detail: 'Click Cancel to keep your PC running.',
      confirmLabel: 'Restart',
    })
    if (!confirmed) {
      return { success: false, cancelled: true, error: 'Restart cancelled.' }
    }
    return await runExecFile('shutdown.exe', ['/r', '/t', '30'])
  },

  'power.cancel_shutdown': async () => {
    return await runExecFile('shutdown.exe', ['/a'])
  },

  'volume.adjust': async (args) => {
    if (!isPlainObject(args) || typeof args.direction !== 'string') {
      return { success: false, error: 'Invalid arguments for volume.adjust.' }
    }
    const script = VOLUME_SCRIPTS[args.direction]
    if (!script) {
      return { success: false, error: `Volume direction "${args.direction}" is not allowed.` }
    }
    return await runExecFile('powershell.exe', ['-NoProfile', '-Command', script])
  },

  'browser.action': async (args) => {
    if (!isPlainObject(args) || typeof args.command !== 'string') {
      return { success: false, error: 'Invalid arguments for browser.action.' }
    }
    const script = BROWSER_ACTION_SCRIPTS[args.command]
    if (!script) {
      return { success: false, error: `Browser action "${args.command}" is not allowed.` }
    }
    return await runExecFile('powershell.exe', ['-NoProfile', '-Command', script])
  },

  'app.focus': async (args) => {
    if (!isPlainObject(args) || typeof args.app !== 'string') {
      return { success: false, error: 'Invalid arguments for app.focus.' }
    }
    const processName = FOCUSABLE_APPS[args.app]
    if (!processName) {
      return { success: false, error: `App "${args.app}" cannot be focused.` }
    }
    return await runExecFile(
      'powershell.exe',
      ['-NoProfile', '-Command', FOCUS_APP_SCRIPT],
      { SEVO_FOCUS_APP: processName }
    )
  },

  'system.battery': async () => {
    return await runExecFile('powershell.exe', ['-NoProfile', '-Command', BATTERY_SCRIPT])
  },
})

ipcMain.handle('run-action', async (event, payload) => {
  if (!isPlainObject(payload) || typeof payload.action !== 'string') {
    return { success: false, error: 'Blocked: invalid action request.' }
  }
  const handler = ACTION_HANDLERS[payload.action]
  if (!handler) {
    return { success: false, error: `Blocked: action "${payload.action}" is not allowed.` }
  }
  try {
    return await handler(payload.args === undefined ? {} : payload.args)
  } catch (err) {
    return { success: false, error: `Blocked: ${err.message}` }
  }
})

ipcMain.handle('open-url', async (event, url) => {
  try {
    const safeUrl = validateHttpUrl(url)
    await shell.openExternal(safeUrl)
    return { success: true, output: safeUrl }
  } catch (err) {
    return { success: false, error: `Blocked: ${err.message}` }
  }
})

ipcMain.handle('minimize-window', () => {
  BrowserWindow.getFocusedWindow()?.minimize()
})

ipcMain.handle('close-window', () => {
  BrowserWindow.getFocusedWindow()?.close()
})

ipcMain.handle('get-system-info', () => {
  return {
    platform: os.platform(),
    hostname: os.hostname(),
    uptime: Math.floor(os.uptime() / 3600) + ' hours',
    totalMemory: Math.round(os.totalmem() / (1024 * 1024 * 1024)) + ' GB',
    freeMemory: Math.round(os.freemem() / (1024 * 1024 * 1024)) + ' GB',
    cpus: os.cpus()[0].model
  }
})

ipcMain.handle('take-screenshot', async () => {
  const screenshotPath = path.join(app.getPath('pictures'), `sevo_${Date.now()}.png`)
  const result = await runExecFile(
    'powershell.exe',
    ['-NoProfile', '-Command', SCREENSHOT_SCRIPT],
    { SEVO_SCREENSHOT_PATH: screenshotPath }
  )
  return result.success ? screenshotPath : null
})

// ── GMAIL OAuth — local server captures auth code ─────────
let gmailAuthServer = null

ipcMain.handle('gmail-auth', async () => {
  return new Promise(async (resolve, reject) => {
    try {
      if (gmailAuthServer) {
        try { gmailAuthServer.close() } catch(_) {}
        gmailAuthServer = null
        await new Promise(r => setTimeout(r, 500))
      }

      const res = await fetch('https://sevo-backend.onrender.com/api/gmail/auth-url')
      const data = await res.json()
      const authUrl = data.auth_url

      const code = await new Promise((resolveCode, rejectCode) => {
        let resolved = false

        gmailAuthServer = http.createServer((req, res) => {
          try {
            const urlStr = req.url || '/'

            // Ignore favicon requests
            if (urlStr === '/favicon.ico') {
              res.writeHead(404)
              res.end()
              return
            }

            const url = new URL(urlStr, 'http://localhost:8765')
            const code = url.searchParams.get('code')
            const error = url.searchParams.get('error')

            if (error) {
              res.writeHead(400, { 'Content-Type': 'text/html' })
              res.end(`<h2>Authentication failed: ${error}. You can close this tab.</h2>`)
              if (!resolved) {
                resolved = true
                rejectCode(new Error(`OAuth error: ${error}`))
              }
              return
            }

            if (code) {
              res.writeHead(200, { 'Content-Type': 'text/html' })
              res.end('<h2>SEVO: Gmail connected. You can close this tab.</h2>')
              if (!resolved) {
                resolved = true
                resolveCode(code)
              }
              return
            }

            // No code in URL yet
            res.writeHead(200, { 'Content-Type': 'text/plain' })
            res.end('Waiting for authorization...')
          } catch(err) {
            res.writeHead(500)
            res.end('Error')
          }
        })

        gmailAuthServer.on('error', (err) => {
          if (!resolved) {
            resolved = true
            rejectCode(new Error(`Server error: ${err.message}`))
          }
        })

        // Listen without explicit host to bind on both IPv4 and IPv6
        gmailAuthServer.listen(8765, () => {
          shell.openExternal(authUrl)
        })

        setTimeout(() => {
          if (!resolved) {
            resolved = true
            rejectCode(new Error('OAuth timeout after 2 minutes'))
          }
        }, 120000)
      })

      if (gmailAuthServer) {
        gmailAuthServer.close()
        gmailAuthServer = null
      }

      const tokenRes = await fetch('https://sevo-backend.onrender.com/api/gmail/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      })
      const tokenData = await tokenRes.json()
      if (tokenData.success) {
        resolve('authenticated')
      } else {
        reject(new Error('Token exchange failed'))
      }
    } catch (e) {
      if (gmailAuthServer) {
        try { gmailAuthServer.close() } catch(_) {}
        gmailAuthServer = null
      }
      reject(e)
    }
  })
})

// ── GOOGLE SIGN-IN (Supabase, PKCE) — local server captures the code ─────
// Same shape as the Gmail OAuth handler above (external browser + local
// callback listener), on a separate port so the two never collide even
// though they're never actually used at the same time. Unlike Gmail's flow,
// this one doesn't exchange the code itself — the renderer already holds
// the Supabase client and its PKCE code_verifier, so it calls
// exchangeCodeForSession(code) directly once this resolves.
let googleAuthServer = null

ipcMain.handle('google-oauth', async (event, authUrl) => {
  console.log('[Google OAuth] Handler invoked. authUrl:', authUrl)
  return new Promise(async (resolve, reject) => {
    try {
      if (googleAuthServer) {
        console.log('[Google OAuth] Closing a leftover server from a previous attempt')
        try { googleAuthServer.close() } catch(_) {}
        googleAuthServer = null
        await new Promise(r => setTimeout(r, 500))
      }

      const code = await new Promise((resolveCode, rejectCode) => {
        let resolved = false

        googleAuthServer = http.createServer((req, res) => {
          try {
            const urlStr = req.url || '/'
            console.log('[Google OAuth] Incoming request to local server:', urlStr)

            if (urlStr === '/favicon.ico') {
              res.writeHead(404)
              res.end()
              return
            }

            const url = new URL(urlStr, 'http://localhost:8766')
            const code = url.searchParams.get('code')
            const error = url.searchParams.get('error')
            console.log('[Google OAuth] Parsed params — code present:', !!code, '| error present:', !!error, error || '')

            if (error) {
              res.writeHead(400, { 'Content-Type': 'text/html' })
              res.end(`<h2>Sign-in failed: ${error}. You can close this tab.</h2>`)
              if (!resolved) {
                resolved = true
                console.log('[Google OAuth] Rejecting — error param from redirect:', error)
                rejectCode(new Error(`OAuth error: ${error}`))
              }
              return
            }

            if (code) {
              res.writeHead(200, { 'Content-Type': 'text/html' })
              res.end('<h2>SEVO: Signed in with Google. You can close this tab.</h2>')
              if (!resolved) {
                resolved = true
                console.log('[Google OAuth] Resolving with code (first 10 chars):', code.slice(0, 10) + '...')
                resolveCode(code)
              }
              return
            }

            console.log('[Google OAuth] Request had neither code nor error — ignoring, still waiting')
            res.writeHead(200, { 'Content-Type': 'text/plain' })
            res.end('Waiting for authorization...')
          } catch(err) {
            console.error('[Google OAuth] Error inside request handler:', err)
            res.writeHead(500)
            res.end('Error')
          }
        })

        googleAuthServer.on('error', (err) => {
          console.error('[Google OAuth] Local server itself errored (e.g. port already in use):', err)
          if (!resolved) {
            resolved = true
            rejectCode(new Error(`Server error: ${err.message}`))
          }
        })

        // Listen without explicit host to bind on both IPv4 and IPv6
        googleAuthServer.listen(8766, () => {
          console.log('[Google OAuth] Local server listening on port 8766. Opening system browser...')
          shell.openExternal(authUrl)
        })

        setTimeout(() => {
          if (!resolved) {
            resolved = true
            console.log('[Google OAuth] Timed out after 2 minutes — local server never received a callback with code or error')
            rejectCode(new Error('OAuth timeout after 2 minutes'))
          }
        }, 120000)
      })

      if (googleAuthServer) {
        googleAuthServer.close()
        googleAuthServer = null
      }

      console.log('[Google OAuth] Handler resolving successfully with code')
      resolve(code)
    } catch (e) {
      console.error('[Google OAuth] Handler caught an error, rejecting:', e)
      if (googleAuthServer) {
        try { googleAuthServer.close() } catch(_) {}
        googleAuthServer = null
      }
      reject(e)
    }
  })
})

// ── VOICE — msedge-tts (Microsoft Edge Neural TTS) ──────────
// Uses en-US-JennyNeural — warm, female, human-sounding.
// Synthesizes MP3 and returns it as base64 to the frontend.
// Falls back to pyttsx3 only if msedge-tts fails.

const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts')

ipcMain.handle('elevenlabs-speak', async (event, { text }) => {
  const clean = text
    .replace(/[#*`]/g, '')
    .replace(/<[^>]*>/g, '')
    .slice(0, 500)
    .trim()

  if (!clean) return { audio: null, content_type: null }

  try {
    // ── Primary: msedge-tts ──────────────────────────────────
    const tts = new MsEdgeTTS()
    await tts.setMetadata(
      'en-US-JennyNeural',
      OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
    )

    const mp3Data = await new Promise((resolve, reject) => {
      const { audioStream } = tts.toStream(clean)
      const chunks = []

      audioStream.on('data', (chunk) => chunks.push(chunk))
      audioStream.on('close', () => {
        try {
          resolve(Buffer.concat(chunks))
        } catch (e) {
          reject(e)
        }
      })
      audioStream.on('error', reject)
    })

    if (!mp3Data || mp3Data.length === 0) {
      throw new Error('TTS stream returned empty data')
    }

    // Return base64 MP3 to the frontend
    return {
      audio: mp3Data.toString('base64'),
      content_type: 'audio/mpeg'
    }

  } catch (edgeError) {
    // ── Fallback: pyttsx3 (degraded mode — robotic but functional) ──
    console.error('[SEVO Voice] msedge-tts failed, falling back to pyttsx3:', edgeError.message)

    return new Promise((resolve) => {
      const scriptPath = path.join(os.tmpdir(), `sevo_tts_${Date.now()}.py`)
      const pyScript = `
import pyttsx3, sys
text = sys.stdin.read()
e = pyttsx3.init()
voices = e.getProperty('voices')
female = voices[1] if len(voices) > 1 else voices[0]
e.setProperty('voice', female.id)
e.setProperty('rate', 175)
e.setProperty('volume', 1.0)
e.say(text)
e.runAndWait()
`
      fs.writeFileSync(scriptPath, pyScript)
      const child = exec(`python "${scriptPath}"`, { timeout: 20000 }, () => {
        try { fs.unlinkSync(scriptPath) } catch (_) {}
        // Resolve with null audio so frontend knows it was handled natively
        resolve({ audio: null, content_type: null })
      })
      child.stdin.write(clean)
      child.stdin.end()
    })
  }
})

// ── RELIABLE SHUTDOWN SEQUENCE ─────────────────────────────
let mainWindow = null
let isQuitting = false
let closeTimeout = null

ipcMain.on('ready-to-close', () => {
  if (closeTimeout) clearTimeout(closeTimeout)
  isQuitting = true
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy()
  }
})

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 820,
    resizable: false,
    frame: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    },
    title: 'SEVO'
  })

  mainWindow.on('close', (event) => {
    event.preventDefault()
    if (!isQuitting) {
      isQuitting = true
      mainWindow.webContents.send('app-closing')
      closeTimeout = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy()
        }
      }, 15000)
    }
  })

  mainWindow.loadFile('index.html')
}

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

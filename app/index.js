// Connect to the Socket.IO server. The client script is served by the
// server at /socket.io/socket.io.js, so no npm package is needed here.
const socket = io()

// --- DOM references ---
const statusEl = document.getElementById('status')
const statusText = document.getElementById('status-text')
const clientIdEl = document.getElementById('client-id')

const newGameBtn = document.getElementById('new-game')
const gameInfoEl = document.getElementById('game-info')
const gameIdEl = document.getElementById('game-id')
const shareUrlEl = document.getElementById('share-url')
const copyBtn = document.getElementById('copy-url')
const copyFeedbackEl = document.getElementById('copy-feedback')

// Holds the game returned by the server after a "create" reply.
let game = null
let copyFeedbackTimer = null

// Update the connection status line (connecting / online / offline).
function setStatus(state, text) {
  statusEl.dataset.state = state
  statusText.textContent = text
}

// The New Game button should only work while the socket is connected.
function setConnected(connected) {
  newGameBtn.disabled = !connected
}

// --- Connection events ---

socket.on('connect', () => {
  console.log('socket connected:', socket.id)
  // The server's 'connected' event fills in the client id below.
})

// Custom server event carrying the id assigned to this connection.
socket.on('connected', ({ clientId }) => {
  clientIdEl.textContent = clientId
  setStatus('online', 'Connected')
  setConnected(true)
})

// Initial connection failed (server down, wrong URL, etc.).
socket.on('connect_error', (err) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Connection failed: ${err.message}`)
  setConnected(false)
})

// Connection was lost after it had been established.
socket.on('disconnect', (reason) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Disconnected (${reason})`)
  setConnected(false)
})

// Manager-level reconnect events
socket.io.on('reconnect_attempt', () => setStatus('connecting', 'Reconnecting…'))
socket.io.on('reconnect', () => setStatus('connecting', 'Reconnected — syncing…'))
socket.io.on('reconnect_failed', () => setStatus('offline', 'Could not reconnect'))

// --- Phase 2: create a game ---

newGameBtn.addEventListener('click', () => {
  if (!socket.connected) return

  // Prevent double-clicks while the server is creating the game.
  newGameBtn.disabled = true
  newGameBtn.textContent = 'Creating…'

  // Ask the server for a new game. The reply arrives on 'create' below.
  socket.emit('create')
})

// Server reply: { game: { id, balls, clients, state } }
socket.on('create', ({ game: createdGame }) => {
  game = createdGame

  gameIdEl.textContent = createdGame.id

  // Put the game id in the URL so the link can be shared.
  const shareUrl = new URL(location.href)
  shareUrl.searchParams.set('gameId', createdGame.id)
  history.replaceState(null, '', shareUrl)
  shareUrlEl.value = shareUrl.toString()

  // Show the game panel and restore the button.
  gameInfoEl.hidden = false
  newGameBtn.disabled = false
  newGameBtn.textContent = 'New Game'

  copyFeedbackEl.hidden = true
})

// --- Share link ---

copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shareUrlEl.value)

    // Show "Copied!" briefly.
    copyFeedbackEl.hidden = false
    clearTimeout(copyFeedbackTimer)
    copyFeedbackTimer = setTimeout(() => {
      copyFeedbackEl.hidden = true
    }, 1500)
  } catch {
    // Clipboard blocked: select the text so the user can copy manually
    shareUrlEl.select()
  }
})

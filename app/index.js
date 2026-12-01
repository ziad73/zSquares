// manage UI and trigger/recieve events from the server
const socket = io()

// --- DOM references ---
const statusEl = document.getElementById('status')
const statusText = document.getElementById('status-text')
const clientIdEl = document.getElementById('client-id')

const newGameBtn = document.getElementById('new-game')
const joinGameBtn = document.getElementById('join-game')
const gameMessageEl = document.getElementById('game-message')

const gameInfoEl = document.getElementById('game-info')
const gameIdEl = document.getElementById('game-id')
const playerRoleEl = document.getElementById('player-role')
const gameStatusEl = document.getElementById('game-status')
const playersEl = document.getElementById('players')

const shareUrlEl = document.getElementById('share-url')
const copyBtn = document.getElementById('copy-url')
const copyFeedbackEl = document.getElementById('copy-feedback')

// Holds the game returned by the server after "create" or "join".
let game = null

// The color the server assigned to this connection, if any.
let myColor = null

let copyFeedbackTimer = null

// --- Helpers ---

// Update the connection status line (connecting / online / offline).
function setStatus(state, text) {
  statusEl.dataset.state = state
  statusText.textContent = text
}

// New Game / Join Game only work while connected and not already in a game.
function setConnected(connected) {
  const disabled = !connected || myColor !== null
  newGameBtn.disabled = disabled
  joinGameBtn.disabled = disabled
}

function setGameMessage(text) {
  gameMessageEl.textContent = text
  gameMessageEl.hidden = !text
}

// Put the current game id in the address bar and share field.
function setGameUrl(gameId) {
  const url = new URL(location.href)
  url.searchParams.set('gameId', gameId)
  history.replaceState(null, '', url)
  shareUrlEl.value = url.toString()
}

// Ask the server to join a game. The reply arrives on "join" or "joinError".
function joinGame(gameId) {
  if (!socket.connected || !gameId || myColor) return

  joinGameBtn.disabled = true
  joinGameBtn.textContent = 'Joining…'
  setGameMessage('')

  socket.emit('join', { gameId })
}

// Draw the game's player list and this connection's color.
function renderGame() {
  if (!game) return

  gameInfoEl.hidden = false
  gameIdEl.textContent = game.id
  setGameUrl(game.id)

  const me = game.clients.find((client) => client.clientId === socket.id)
  myColor = me ? me.color : null

  playerRoleEl.hidden = !myColor
  if (myColor) {
    const dot = `<span class="color-dot color-dot--${myColor.toLowerCase()}"></span>`
    playerRoleEl.innerHTML = `You are ${dot} <strong>${myColor}</strong>`
  }

  gameStatusEl.hidden = false
  gameStatusEl.textContent = game.clients.length < 3 ? `Waiting for players (${game.clients.length}/3)` : 'All players joined'

  playersEl.hidden = false
  playersEl.replaceChildren(
    ...game.clients.map((client) => {
      const item = document.createElement('li')
      item.className = 'player'

      const dot = document.createElement('span')
      dot.className = `color-dot color-dot--${client.color.toLowerCase()}`

      const label = document.createElement('span')
      label.textContent = client.clientId === socket.id ? `${client.color} (you)` : client.color

      item.append(dot, label)
      return item
    }),
  )

  // Once in a game, keep New Game / Join Game disabled.
  setConnected(socket.connected)
}

// --- Connection events ---

socket.on('connect', () => {
  console.log('socket connected:', socket.id)
})

// Custom server event carrying the id assigned to this connection.
socket.on('connected', ({ clientId }) => {
  clientIdEl.textContent = clientId
  setStatus('online', 'Connected')
  setConnected(true)

  // If this page was opened from a shared link, join that game.
  const gameId = new URL(location.href).searchParams.get('gameId')
  if (gameId) joinGame(gameId)
})

// Initial connection failed (server down, wrong URL, etc.).
socket.on('connect_error', (err) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Connection failed: ${err.message}`)
  myColor = null
  setConnected(false)
})

// Connection was lost after it had been established.
socket.on('disconnect', (reason) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Disconnected (${reason})`)
  myColor = null
  setConnected(false)
})

// Manager-level reconnect events
socket.io.on('reconnect_attempt', () => setStatus('connecting', 'Reconnecting…'))
socket.io.on('reconnect', () => setStatus('connecting', 'Reconnected — syncing…'))
socket.io.on('reconnect_failed', () => setStatus('offline', 'Could not reconnect'))

// --- Phase 2: create a game ---

newGameBtn.addEventListener('click', () => {
  if (!socket.connected) return

  newGameBtn.disabled = true
  newGameBtn.textContent = 'Creating…'

  socket.emit('create')
})

socket.on('create', ({ game: createdGame }) => {
  game = createdGame

  gameIdEl.textContent = createdGame.id
  setGameUrl(createdGame.id)
  gameInfoEl.hidden = false
  newGameBtn.textContent = 'New Game'
  copyFeedbackEl.hidden = true
  setGameMessage('')

  // Auto-join so the creator becomes the first player (Red).
  joinGame(createdGame.id)
})

// --- Phase 3: join a game ---

joinGameBtn.addEventListener('click', () => {
  const fromUrl = new URL(location.href).searchParams.get('gameId')
  const gameId = fromUrl || window.prompt('Enter the game ID from the shared link')?.trim()

  if (gameId) joinGame(gameId)
})

socket.on('join', ({ game: joinedGame }) => {
  game = joinedGame
  joinGameBtn.textContent = 'Join Game'
  setGameMessage('')
  renderGame()
})

socket.on('joinError', ({ message }) => {
  joinGameBtn.textContent = 'Join Game'
  setConnected(socket.connected)
  setGameMessage(message)
})

// --- Share link ---

copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shareUrlEl.value)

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

// manage UI and trigger/receive events from the server
const socket = io()

// Keep these in sync with MAX_CELLS/MAX_PLAYERS in server/app.js and index.html.
const MAX_CELLS = 200
const MAX_PLAYERS = 8

// --- DOM references ---
const statusEl = document.getElementById('status')
const statusText = document.getElementById('status-text')
const clientIdEl = document.getElementById('client-id')

const newGameForm = document.getElementById('new-game-form')
const cellsInput = document.getElementById('cells-input')
const playersInput = document.getElementById('players-input')
const newGameBtn = document.getElementById('new-game')
const joinGameBtn = document.getElementById('join-game')
const gameMessageEl = document.getElementById('game-message')

const gameInfoEl = document.getElementById('game-info')
const gameIdEl = document.getElementById('game-id')
const playerRoleEl = document.getElementById('player-role')
const gameStatusEl = document.getElementById('game-status')
const playersEl = document.getElementById('players')
const boardPanelEl = document.getElementById('board-panel')
const boardEl = document.getElementById('board')
const scoresEl = document.getElementById('scores')
const winnerEl = document.getElementById('winner')

const shareUrlEl = document.getElementById('share-url')
const copyBtn = document.getElementById('copy-url')
const copyFeedbackEl = document.getElementById('copy-feedback')

// Holds the game returned by the server after "create" or "join".
let game = null

// The color the server assigned to this connection, if any.
let myColor = null

// Number of cell buttons currently rendered (0 until a game is joined).
let cellCount = 0

// Prevent a double submit from creating two games.
let creating = false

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
  const nextUrl = url.toString()

  if (location.href !== nextUrl) {
    history.replaceState(null, '', nextUrl)
  }

  if (shareUrlEl.value !== nextUrl) {
    shareUrlEl.value = nextUrl
  }
}

// Ask the server to join a game. The reply arrives on "join" or "joinError".
function joinGame(gameId) {
  if (!socket.connected || !gameId || myColor) return

  joinGameBtn.disabled = true
  joinGameBtn.textContent = 'Joining…'
  setGameMessage('')

  socket.emit('join', { gameId })
}

// Create the cell buttons once; rebuild only if the count changes.
function buildCells(count) {
  if (count === cellCount) return

  cellCount = count
  const cells = []

  for (let i = 0; i < count; i++) {
    const cell = document.createElement('button')
    cell.type = 'button'
    cell.className = 'cell'
    cell.dataset.cellId = String(i)
    cell.textContent = String(i + 1)
    cells.push(cell)
  }

  boardEl.replaceChildren(...cells)

  // Near-square layout: 20 cells -> 5 columns, 10 -> 4, 5 -> 3.
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)))
  boardEl.style.setProperty('--cols', String(columns))
}

// Paint each cell from game.state and disable claimed cells.
function renderCells() {
  if (!game || !myColor) {
    boardPanelEl.hidden = true
    return
  }

  boardPanelEl.hidden = false
  const state = game.state ?? {}

  for (const cell of boardEl.children) {
    const cellId = Number(cell.dataset.cellId)
    const color = state[cellId]
    const owner = color
      ? game.clients.find((client) => client.color === color)
      : null

    cell.className = 'cell'
    cell.style.removeProperty('--cell-color')

    if (color) {
      cell.classList.add('cell--claimed')
      cell.style.setProperty('--cell-color', color)
      cell.textContent = owner ? `P${owner.number}` : '?'
    } else {
      cell.textContent = String(cellId + 1)
    }

    cell.disabled = Boolean(color) || !socket.connected
    cell.setAttribute(
      'aria-label',
      owner
        ? `Cell ${cellId + 1}, claimed by P${owner.number}`
        : `Cell ${cellId + 1}`,
    )
  }
}

// Tally claimed cells per player and announce a winner when the board is full.
function renderScores() {
  if (!game) return

  const counts = new Map(game.clients.map((client) => [client.number, 0]))

  for (const color of Object.values(game.state ?? {})) {
    const owner = game.clients.find((client) => client.color === color)
    if (owner) counts.set(owner.number, counts.get(owner.number) + 1)
  }

  scoresEl.hidden = false
  scoresEl.replaceChildren(
    ...game.clients.map((client) => {
      const chip = document.createElement('span')
      chip.className = 'score'
      chip.style.setProperty('--dot-color', client.color)
      chip.textContent = `P${client.number}: ${counts.get(client.number)}`
      return chip
    }),
  )

  const claimed = Object.keys(game.state ?? {}).length

  if (claimed < game.cells) {
    winnerEl.hidden = true
    return
  }

  const best = Math.max(...counts.values())
  const cellWord = best === 1 ? 'cell' : 'cells'
  const leaders = game.clients.filter(
    (client) => counts.get(client.number) === best,
  )

  winnerEl.hidden = false

  if (leaders.length === 1) {
    const winner = leaders[0]
    winnerEl.textContent =
      winner.clientId === socket.id
        ? `You win with ${best} ${cellWord}!`
        : `P${winner.number} wins with ${best} ${cellWord}!`
    return
  }

  const labels = leaders.map((client) =>
    client.clientId === socket.id ? 'You' : `P${client.number}`,
  )
  winnerEl.textContent = `Tie: ${labels.join(' & ')} with ${best} ${cellWord} each`
}

// Draw the game's player list, this connection's color, and the board.
function renderGame() {
  if (!game) return

  gameInfoEl.hidden = false
  gameIdEl.textContent = game.id
  setGameUrl(game.id)

  const me = game.clients.find((client) => client.clientId === socket.id)
  myColor = me ? me.color : null

  playerRoleEl.hidden = !me
  if (me) {
    playerRoleEl.innerHTML = `You are <span class="color-dot" style="background:${me.color}"></span> <strong>P${me.number}</strong>`
  }

  gameStatusEl.hidden = false
  gameStatusEl.textContent =
    game.clients.length < game.maxPlayers
      ? `Waiting for players (${game.clients.length}/${game.maxPlayers})`
      : 'All players joined'

  playersEl.hidden = false
  playersEl.replaceChildren(
    ...game.clients.map((client) => {
      const item = document.createElement('li')
      item.className = 'player'

      const dot = document.createElement('span')
      dot.className = 'color-dot'
      dot.style.background = client.color

      const label = document.createElement('span')
      label.textContent =
        client.clientId === socket.id
          ? `P${client.number} (you)`
          : `P${client.number}`

      item.append(dot, label)
      return item
    }),
  )

  // Once in a game, keep New Game / Join Game disabled.
  setConnected(socket.connected)

  // Draw the board, then refresh scores/winner from the same state.
  buildCells(game.cells)
  renderCells()
  renderScores()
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
  creating = false

  // If this page was opened from a shared link, join that game.
  const gameId = new URL(location.href).searchParams.get('gameId')
  if (gameId) joinGame(gameId)
})

// Initial connection failed (server down, wrong URL, etc.).
socket.on('connect_error', (err) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Connection failed: ${err.message}`)
  myColor = null
  creating = false
  newGameBtn.textContent = 'New Game'
  joinGameBtn.textContent = 'Join Game'
  setConnected(false)
  renderCells()
})

// Connection was lost after it had been established.
socket.on('disconnect', (reason) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Disconnected (${reason})`)
  myColor = null
  creating = false
  newGameBtn.textContent = 'New Game'
  joinGameBtn.textContent = 'Join Game'
  setConnected(false)
  renderCells()
})

// Manager-level reconnect events
socket.io.on('reconnect_attempt', () => setStatus('connecting', 'Reconnecting…'))
socket.io.on('reconnect', () => setStatus('connecting', 'Reconnected — syncing…'))
socket.io.on('reconnect_failed', () => setStatus('offline', 'Could not reconnect'))

// --- Phase 2: create a game ---

newGameForm.addEventListener('submit', (event) => {
  event.preventDefault()

  if (!socket.connected || myColor || creating) return

  const cells = Number(cellsInput.value)
  const players = Number(playersInput.value)

  if (!Number.isInteger(cells) || cells < 1 || cells > MAX_CELLS) {
    setGameMessage(`Cells must be between 1 and ${MAX_CELLS}`)
    return
  }

  if (!Number.isInteger(players) || players < 1 || players > MAX_PLAYERS) {
    setGameMessage(`Players must be between 1 and ${MAX_PLAYERS}`)
    return
  }

  creating = true
  newGameBtn.disabled = true
  newGameBtn.textContent = 'Creating…'
  setGameMessage('')

  socket.emit('create', { cells, players })
})

socket.on('create', ({ game: createdGame }) => {
  game = createdGame
  creating = false

  gameIdEl.textContent = createdGame.id
  setGameUrl(createdGame.id)
  gameInfoEl.hidden = false
  newGameBtn.textContent = 'New Game'
  copyFeedbackEl.hidden = true
  setGameMessage('')

  // Auto-join so the creator becomes the first player.
  joinGame(createdGame.id)
})

socket.on('createError', ({ message }) => {
  creating = false
  newGameBtn.textContent = 'New Game'
  setConnected(socket.connected)
  setGameMessage(message)
})

// --- Phase 3: join a game ---

joinGameBtn.addEventListener('click', () => {
  const fromUrl = new URL(location.href).searchParams.get('gameId')
  const gameId =
    fromUrl || window.prompt('Enter the game ID from the shared link')?.trim()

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

// --- Phase 4: play ---

boardEl.addEventListener('click', (event) => {
  const cell = event.target.closest('.cell')
  if (!cell || cell.disabled) return
  if (!game || !myColor) return

  const cellId = Number(cell.dataset.cellId)
  if (game.state[cellId]) return

  socket.emit('play', { gameId: game.id, cellId })
})

socket.on('update', ({ game: updatedGame }) => {
  game = updatedGame
  renderGame()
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

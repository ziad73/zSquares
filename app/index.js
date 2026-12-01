// manage UI and trigger/receive events from the server
const socket = io()

// Keep these in sync with MAX_CELLS/MAX_PLAYERS in server/app.js and index.html.
const MAX_CELLS = 200
const MAX_PLAYERS = 8
const BOARD_HINT = 'Click or tap an empty cell to claim it for your color.'
const GAME_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// --- DOM references ---
const statusEl = document.getElementById('status')
const statusText = document.getElementById('status-text')
const clientIdEl = document.getElementById('client-id')

const newGameForm = document.getElementById('new-game-form')
const cellsInput = document.getElementById('cells-input')
const playersInput = document.getElementById('players-input')
const newGameBtn = document.getElementById('new-game')
const joinGameBtn = document.getElementById('join-game')

const newGameDialog = document.getElementById('new-game-dialog')
const createGameBtn = document.getElementById('create-game')
const newGameCancel = document.getElementById('new-game-cancel')
const newGameErrorEl = document.getElementById('new-game-error')

const actionsEl = document.getElementById('actions')
const welcomeEl = document.getElementById('welcome')

const joinDialog = document.getElementById('join-dialog')
const joinForm = document.getElementById('join-form')
const joinInput = document.getElementById('join-input')
const joinSubmit = document.getElementById('join-submit')
const joinCancel = document.getElementById('join-cancel')
const joinErrorEl = document.getElementById('join-error')

const messageDialog = document.getElementById('message-dialog')
const messageTitle = document.getElementById('message-dialog-title')
const messageText = document.getElementById('message-dialog-text')
const messageOk = document.getElementById('message-dialog-ok')

const leaveGameBtn = document.getElementById('leave-game')
const leaveDialog = document.getElementById('leave-dialog')
const leaveConfirm = document.getElementById('leave-confirm')
const leaveStay = document.getElementById('leave-stay')

const gameOverDialog = document.getElementById('game-over-dialog')
const gameOverText = document.getElementById('game-over-text')
const gameOverLeave = document.getElementById('game-over-leave')
const gameOverView = document.getElementById('game-over-view')

const gameInfoEl = document.getElementById('game-info')
const gameIdEl = document.getElementById('game-id')
const playerRoleEl = document.getElementById('player-role')
const gameStatusEl = document.getElementById('game-status')
const playersEl = document.getElementById('players')
const boardPanelEl = document.getElementById('board-panel')
const boardEl = document.getElementById('board')
const boardHintEl = document.getElementById('board-hint')
const scoresEl = document.getElementById('scores')
const winnerEl = document.getElementById('winner')

const shareUrlEl = document.getElementById('share-url')
const copyBtn = document.getElementById('copy-url')
const copyIdBtn = document.getElementById('copy-id')
const copyFeedbackEl = document.getElementById('copy-feedback')

// Holds the game returned by the server after "create" or "join".
let game = null

// The color the server assigned to this connection, if any.
let myColor = null

// Number of cell buttons currently rendered (0 until a game is joined).
let cellCount = 0

// Avoid re-running board measurements on every 500 ms game update.
let boardLayoutKey = ''

// Prevent a double submit from creating two games.
let creating = false

// Tracks whether the in-flight join came from the join dialog.
let joiningFromDialog = false

// Prevent repeated leave requests and re-opening the game-over popup.
let leaving = false
let gameOverShownForGameId = null

let copyFeedbackTimer = null

// --- Helpers ---

// Update the connection status line (connecting / online / offline).
function setStatus(state, text) {
  statusEl.dataset.state = state
  statusText.textContent = text
}

// Keep the landing content and in-game controls mutually exclusive.
function updateHomeVisibility() {
  const inGame = Boolean(game)
  actionsEl.hidden = inGame
  welcomeEl.hidden = inGame
}

// New Game / Join Game only work while connected and not already in a game.
function setConnected(connected) {
  const disabled = !connected || myColor !== null
  newGameBtn.disabled = disabled
  joinGameBtn.disabled = disabled
  createGameBtn.disabled = disabled || creating
  leaveGameBtn.disabled = !connected
}

function showNewGameError(message) {
  newGameErrorEl.textContent = message
  newGameErrorEl.hidden = false
}

function clearNewGameError() {
  newGameErrorEl.textContent = ''
  newGameErrorEl.hidden = true
}

function resetNewGameDialog() {
  clearNewGameError()
  createGameBtn.disabled = !socket.connected || myColor !== null || creating
  createGameBtn.textContent = 'Create Game'
  newGameCancel.disabled = false
}

function openNewGameDialog() {
  if (newGameDialog.open) {
    cellsInput.focus()
    cellsInput.select()
    return
  }

  resetNewGameDialog()
  newGameDialog.showModal()
  cellsInput.focus()
  cellsInput.select()
}

function normaliseGameId(value) {
  const raw = value.trim()
  if (!raw) return null

  const queryMatch = raw.match(/[?&]gameId=([^&#]+)/i)
  let candidate = raw

  if (queryMatch) {
    try {
      candidate = decodeURIComponent(queryMatch[1])
    } catch {
      candidate = queryMatch[1]
    }
  }

  const gameId = candidate.trim().toLowerCase()

  return GAME_ID_PATTERN.test(gameId) ? gameId : null
}

function showJoinError(message) {
  joinErrorEl.textContent = message
  joinErrorEl.hidden = false
}

function clearJoinError() {
  joinErrorEl.textContent = ''
  joinErrorEl.hidden = true
}

function resetJoinDialog() {
  clearJoinError()
  joinSubmit.disabled = false
  joinSubmit.textContent = 'Join'
  joinCancel.disabled = false
}

function showFailure(title, message) {
  // A join failure belongs inside the join dialog so the user can retry.
  if (joinDialog.open) {
    showJoinError(message)
    return
  }

  // The same applies to a create failure while the create dialog is open.
  if (newGameDialog.open) {
    showNewGameError(message)
    return
  }

  messageTitle.textContent = title
  messageText.textContent = message

  if (!messageDialog.open) {
    messageDialog.showModal()
  }

  messageOk.focus()
}

function openJoinDialog() {
  if (joinDialog.open) {
    joinInput.focus()
    joinInput.select()
    return
  }

  resetJoinDialog()
  const gameId = new URL(location.href).searchParams.get('gameId')
  joinInput.value = gameId || ''

  joinDialog.showModal()
  joinInput.focus()
  joinInput.select()
}

// The server's game.colors array is identical for every player and is fixed
// for the lifetime of the game. Using its index keeps palette slots consistent
// across clients, including after someone leaves and a new player joins.
function colorIndex(client) {
  const slot = game?.colors?.indexOf(client.color) ?? -1
  if (slot >= 0) return String(slot)

  // Fallback for incomplete game data: use the player's server number.
  return String(Math.max(0, Math.min(7, (client.number - 1) % 8)))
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

// Remove the game id so a reload does not try to rejoin a game we left.
function clearGameUrl() {
  const url = new URL(location.href)
  url.searchParams.delete('gameId')
  const nextUrl = url.toString()

  if (location.href !== nextUrl) {
    history.replaceState(null, '', nextUrl)
  }
}

function resetLeaveDialog() {
  leaveConfirm.disabled = false
  leaveConfirm.textContent = 'Leave Game'
  leaveStay.disabled = false
}

function openLeaveDialog() {
  if (!game || leaving) return

  if (!socket.connected) {
    showFailure('Not Connected', 'Wait for the connection and try again.')
    return
  }

  resetLeaveDialog()
  leaveDialog.showModal()
  leaveStay.focus()
}

function beginLeave() {
  if (!game || leaving) return

  if (!socket.connected) {
    showFailure('Not Connected', 'Wait for the connection and try again.')
    return
  }

  leaving = true
  leaveConfirm.disabled = true
  leaveConfirm.textContent = 'Leaving…'
  leaveStay.disabled = true
  socket.emit('leave')
}

// Clear all per-game UI and return to the landing screen.
function resetToLobby() {
  game = null
  myColor = null
  cellCount = 0
  boardLayoutKey = ''
  gameOverShownForGameId = null
  leaving = false

  if (leaveDialog.open) leaveDialog.close()
  if (gameOverDialog.open) gameOverDialog.close()

  resetLeaveDialog()
  gameOverLeave.disabled = false
  gameOverLeave.textContent = 'Leave Game'
  gameOverText.textContent = ''

  gameInfoEl.hidden = true
  gameIdEl.textContent = '—'
  gameIdEl.removeAttribute('title')
  shareUrlEl.value = ''
  copyFeedbackEl.hidden = true
  clearTimeout(copyFeedbackTimer)

  playerRoleEl.hidden = true
  playerRoleEl.replaceChildren()
  gameStatusEl.hidden = true
  gameStatusEl.textContent = ''

  playersEl.hidden = true
  playersEl.replaceChildren()

  boardPanelEl.hidden = true
  boardEl.replaceChildren()
  boardHintEl.textContent = BOARD_HINT
  scoresEl.hidden = true
  scoresEl.replaceChildren()
  winnerEl.hidden = true
  winnerEl.textContent = ''

  clearGameUrl()
  updateHomeVisibility()
  setConnected(socket.connected)

  newGameBtn.textContent = 'New Game'
  joinGameBtn.textContent = 'Join Game'
}

// Ask the server to join a game. The reply arrives on "join" or "joinError".
function joinGame(gameId, { fromDialog = false } = {}) {
  if (!socket.connected || !gameId || myColor) return false

  joiningFromDialog = fromDialog
  newGameBtn.disabled = true
  joinGameBtn.disabled = true
  joinGameBtn.textContent = 'Joining…'

  if (fromDialog) {
    clearJoinError()
    joinSubmit.disabled = true
    joinSubmit.textContent = 'Joining…'
    joinCancel.disabled = true
  }

  socket.emit('join', { gameId })
  return true
}

// Choose a near-square layout that stays readable on small screens.
// Large boards may become taller, but cells keep a usable tap target and the
// labels scale with the actual cell size instead of the viewport width.
function layoutBoard() {
  if (!game || !myColor || boardPanelEl.hidden) return

  const panelStyle = getComputedStyle(boardPanelEl)
  const boardStyle = getComputedStyle(boardEl)
  const available =
    boardPanelEl.clientWidth -
    parseFloat(panelStyle.paddingLeft) -
    parseFloat(panelStyle.paddingRight) -
    parseFloat(boardStyle.paddingLeft) -
    parseFloat(boardStyle.paddingRight)

  if (!Number.isFinite(available) || available <= 0) return

  const gap = parseFloat(boardStyle.columnGap || boardStyle.gap) || 0
  const minCell = window.matchMedia('(max-width: 520px)').matches ? 30 : 32
  const preferredColumns = Math.max(1, Math.ceil(Math.sqrt(game.cells)))
  const maxColumns = Math.max(
    1,
    Math.floor((available + gap) / (minCell + gap)),
  )
  const columns = Math.min(preferredColumns, maxColumns)
  const cellSize = (available - (columns - 1) * gap) / columns
  const fontSize = Math.max(9, Math.min(18, Math.floor(cellSize * 0.38)))

  const layoutKey = `${game.cells}:${available.toFixed(2)}:${minCell}`
  if (layoutKey === boardLayoutKey) return
  boardLayoutKey = layoutKey

  boardEl.style.setProperty('--cols', String(columns))
  boardEl.style.setProperty('--cell-font', `${fontSize}px`)
}

window.addEventListener('resize', layoutBoard)

// Create the cell buttons once; rebuild only if the count changes.
function buildCells(count) {
  if (count === cellCount) return

  cellCount = count
  boardLayoutKey = ''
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

    if (owner) {
      cell.dataset.owner = colorIndex(owner)
      cell.textContent = `P${owner.number}`
    } else if (color) {
      delete cell.dataset.owner
      cell.textContent = '?'
    } else {
      delete cell.dataset.owner
      cell.textContent = String(cellId + 1)
    }

    cell.disabled =
      Boolean(color) || !socket.connected || Boolean(game.finished)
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
      chip.className = 'score-chip'
      if (client.left) chip.classList.add('score-chip--offline')

      const swatch = document.createElement('span')
      swatch.className = 'swatch'
      swatch.dataset.owner = colorIndex(client)

      const label = document.createElement('span')
      label.textContent = `P${client.number}: ${counts.get(client.number)}`

      chip.append(swatch, label)
      return chip
    }),
  )

  const claimed = Object.keys(game.state ?? {}).length

  if (!game.finished && claimed < game.cells) {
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

// Show the end-of-game popup once per finished game.
function maybeShowGameOver() {
  if (!game?.finished || gameOverShownForGameId === game.id) return

  gameOverShownForGameId = game.id
  gameOverText.textContent = winnerEl.textContent || 'The board is full.'

  if (leaveDialog.open) leaveDialog.close()
  if (!gameOverDialog.open) gameOverDialog.showModal()
  gameOverLeave.focus()
}

// Draw the game's player list, this connection's color, and the board.
function renderGame() {
  if (!game) return

  updateHomeVisibility()
  gameInfoEl.hidden = false
  gameIdEl.textContent = game.id
  gameIdEl.title = game.id
  setGameUrl(game.id)

  const me = game.clients.find((client) => client.clientId === socket.id)
  myColor = me ? me.color : null

  playerRoleEl.hidden = !me
  if (me) {
    playerRoleEl.innerHTML = `You are <span class="color-dot" data-owner="${colorIndex(me)}"></span> <strong>P${me.number}</strong>`
  }

  gameStatusEl.hidden = false
  gameStatusEl.textContent = game.finished
    ? 'Game over'
    : game.clients.length < game.maxPlayers
      ? `Waiting for players (${game.clients.length}/${game.maxPlayers})`
      : 'All players joined'

  boardHintEl.textContent = game.finished
    ? 'Game over. View the final board or leave the game.'
    : BOARD_HINT

  playersEl.hidden = false
  playersEl.replaceChildren(
    ...game.clients.map((client) => {
      const item = document.createElement('li')
      item.className = 'player'
      if (client.left) item.classList.add('player--offline')

      const dot = document.createElement('span')
      dot.className = 'color-dot'
      dot.dataset.owner = colorIndex(client)

      const label = document.createElement('span')
      const name =
        client.clientId === socket.id
          ? `P${client.number} (you)`
          : `P${client.number}`
      label.textContent = client.left ? `${name} (left)` : name

      item.append(dot, label)
      return item
    }),
  )

  // Once in a game, keep New Game / Join Game disabled.
  setConnected(socket.connected)

  // Draw the board, then refresh scores/winner from the same state.
  buildCells(game.cells)
  renderCells()
  layoutBoard()
  renderScores()
  maybeShowGameOver()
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
  if (gameId && !joinDialog.open && !newGameDialog.open) joinGame(gameId)
})

// Initial connection failed (server down, wrong URL, etc.).
socket.on('connect_error', (err) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Connection failed: ${err.message}`)
  myColor = null
  creating = false
  joiningFromDialog = false
  newGameBtn.textContent = 'New Game'
  joinGameBtn.textContent = 'Join Game'
  resetJoinDialog()
  resetNewGameDialog()
  setConnected(false)
  renderCells()
  showFailure('Connection Failed', err.message)
})

// Connection was lost after it had been established.
socket.on('disconnect', (reason) => {
  const wasLeaving = leaving
  leaving = false
  resetLeaveDialog()
  if (leaveDialog.open) leaveDialog.close()
  if (wasLeaving) resetToLobby()

  clientIdEl.textContent = '—'
  setStatus('offline', `Disconnected (${reason})`)
  myColor = null
  creating = false
  joiningFromDialog = false
  newGameBtn.textContent = 'New Game'
  joinGameBtn.textContent = 'Join Game'
  resetJoinDialog()
  resetNewGameDialog()
  setConnected(false)
  renderCells()

  if (joinDialog.open) {
    showJoinError('Connection lost. Wait for the connection and try again.')
  }

  if (newGameDialog.open) {
    showNewGameError('Connection lost. Wait for the connection and try again.')
  }
})

// Manager-level reconnect events
socket.io.on('reconnect_attempt', () => setStatus('connecting', 'Reconnecting…'))
socket.io.on('reconnect', () => setStatus('connecting', 'Reconnected — syncing…'))
socket.io.on('reconnect_failed', () => {
  setStatus('offline', 'Could not reconnect')
  showFailure(
    'Connection Lost',
    'Could not reconnect to the server. Check your connection and reload the page.',
  )
})

// --- Phase 2: create a game ---

newGameBtn.addEventListener('click', () => {
  if (!socket.connected) {
    showFailure('Not Connected', 'Wait for the connection and try again.')
    return
  }

  if (myColor) return
  openNewGameDialog()
})

newGameForm.addEventListener('submit', (event) => {
  event.preventDefault()

  if (creating) return

  if (!socket.connected) {
    showNewGameError('You are offline. Wait for the connection and try again.')
    return
  }

  if (myColor) {
    newGameDialog.close()
    return
  }

  const cells = Number(cellsInput.value)
  const players = Number(playersInput.value)

  if (!Number.isInteger(cells) || cells < 1 || cells > MAX_CELLS) {
    showNewGameError(`Cells must be between 1 and ${MAX_CELLS}.`)
    cellsInput.focus()
    cellsInput.select()
    return
  }

  if (!Number.isInteger(players) || players < 1 || players > MAX_PLAYERS) {
    showNewGameError(`Players must be between 1 and ${MAX_PLAYERS}.`)
    playersInput.focus()
    playersInput.select()
    return
  }

  creating = true
  createGameBtn.disabled = true
  createGameBtn.textContent = 'Creating…'
  newGameCancel.disabled = true

  socket.emit('create', { cells, players })
})

cellsInput.addEventListener('input', clearNewGameError)
playersInput.addEventListener('input', clearNewGameError)

newGameCancel.addEventListener('click', () => newGameDialog.close())

newGameDialog.addEventListener('cancel', (event) => {
  if (creating) event.preventDefault()
})

newGameDialog.addEventListener('click', (event) => {
  if (event.target === newGameDialog && !creating) {
    newGameDialog.close()
  }
})

newGameDialog.addEventListener('close', resetNewGameDialog)

socket.on('create', ({ game: createdGame }) => {
  game = createdGame
  creating = false

  if (newGameDialog.open) {
    newGameDialog.close()
  }

  updateHomeVisibility()
  gameIdEl.textContent = createdGame.id
  gameIdEl.title = createdGame.id
  setGameUrl(createdGame.id)
  gameInfoEl.hidden = false
  copyFeedbackEl.hidden = true

  // Auto-join so the creator becomes the first player.
  joinGame(createdGame.id)
})

socket.on('createError', ({ message }) => {
  creating = false
  setConnected(socket.connected)

  if (newGameDialog.open) {
    resetNewGameDialog()
    showNewGameError(message)
    return
  }

  showFailure('Could Not Create Game', message)
})

// --- Phase 3: join a game ---

joinGameBtn.addEventListener('click', () => {
  if (!socket.connected) {
    showFailure('Not Connected', 'Wait for the connection and try again.')
    return
  }

  if (myColor) return
  openJoinDialog()
})

joinForm.addEventListener('submit', (event) => {
  event.preventDefault()

  if (joiningFromDialog) return

  const gameId = normaliseGameId(joinInput.value)

  if (!gameId) {
    showJoinError('Enter a valid game ID or share link.')
    joinInput.focus()
    return
  }

  if (!socket.connected) {
    showJoinError('You are offline. Wait for the connection and try again.')
    return
  }

  if (myColor) {
    joinDialog.close()
    return
  }

  joinGame(gameId, { fromDialog: true })
})

joinInput.addEventListener('input', clearJoinError)

joinCancel.addEventListener('click', () => joinDialog.close())

joinDialog.addEventListener('cancel', (event) => {
  if (joiningFromDialog) event.preventDefault()
})

joinDialog.addEventListener('click', (event) => {
  if (event.target === joinDialog && !joiningFromDialog) {
    joinDialog.close()
  }
})

joinDialog.addEventListener('close', resetJoinDialog)

messageOk.addEventListener('click', () => messageDialog.close())

messageDialog.addEventListener('click', (event) => {
  if (event.target === messageDialog) {
    messageDialog.close()
  }
})

leaveGameBtn.addEventListener('click', openLeaveDialog)

leaveConfirm.addEventListener('click', beginLeave)

leaveStay.addEventListener('click', () => leaveDialog.close())

leaveDialog.addEventListener('cancel', (event) => {
  if (leaving) event.preventDefault()
})

leaveDialog.addEventListener('click', (event) => {
  if (event.target === leaveDialog && !leaving) {
    leaveDialog.close()
  }
})

leaveDialog.addEventListener('close', resetLeaveDialog)

gameOverLeave.addEventListener('click', () => {
  gameOverDialog.close()
  beginLeave()
})

gameOverView.addEventListener('click', () => gameOverDialog.close())

gameOverDialog.addEventListener('click', (event) => {
  if (event.target === gameOverDialog) {
    gameOverDialog.close()
  }
})

socket.on('left', () => {
  leaving = false
  resetToLobby()
})

socket.on('leaveError', ({ message }) => {
  leaving = false
  resetLeaveDialog()

  if (leaveDialog.open) leaveDialog.close()
  if (game) resetToLobby()
  showFailure('Could Not Leave Game', message)
})

socket.on('join', ({ game: joinedGame }) => {
  game = joinedGame
  joiningFromDialog = false
  joinGameBtn.textContent = 'Join Game'
  joinSubmit.disabled = false
  joinSubmit.textContent = 'Join'
  joinCancel.disabled = false

  if (joinDialog.open) {
    joinDialog.close()
  }

  if (newGameDialog.open) {
    newGameDialog.close()
  }

  renderGame()
})

socket.on('joinError', ({ message }) => {
  const wasFromDialog = joiningFromDialog
  joiningFromDialog = false
  joinGameBtn.textContent = 'Join Game'
  setConnected(socket.connected)
  joinSubmit.disabled = false
  joinSubmit.textContent = 'Join'
  joinCancel.disabled = false

  if (wasFromDialog && joinDialog.open) {
    showJoinError(message)
    joinInput.focus()
    return
  }

  // If an automatic rejoin fails, do not leave the page stuck on a stale game.
  if (game) resetToLobby()

  showFailure('Could Not Join Game', message)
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

socket.on('gameOver', ({ game: finishedGame }) => {
  game = finishedGame
  renderGame()
})

// --- Share links and IDs ---

function showCopyFeedback(message) {
  copyFeedbackEl.textContent = message
  copyFeedbackEl.hidden = false
  clearTimeout(copyFeedbackTimer)
  copyFeedbackTimer = setTimeout(() => {
    copyFeedbackEl.hidden = true
  }, 1500)
}

function selectElementText(element) {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

copyBtn.addEventListener('click', async () => {
  if (!shareUrlEl.value) return

  try {
    await navigator.clipboard.writeText(shareUrlEl.value)
    showCopyFeedback('Link copied!')
  } catch {
    // Clipboard blocked: select the text so the user can copy manually.
    shareUrlEl.focus()
    shareUrlEl.select()
  }
})

copyIdBtn.addEventListener('click', async () => {
  if (!game) return

  try {
    await navigator.clipboard.writeText(game.id)
    showCopyFeedback('Game ID copied!')
  } catch {
    // Clipboard blocked: select the ID so the user can copy manually.
    selectElementText(gameIdEl)
  }
})

shareUrlEl.addEventListener('focus', () => shareUrlEl.select())
shareUrlEl.addEventListener('click', () => shareUrlEl.select())

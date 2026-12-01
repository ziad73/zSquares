const socket = io()

const statusEl = document.getElementById('status')
const statusText = document.getElementById('status-text')
const clientIdEl = document.getElementById('client-id')

function setStatus(state, text) {
  statusEl.dataset.state = state
  statusText.textContent = text
}

socket.on('connect', () => {
  console.log('socket connected:', socket.id)
  // The server's 'connected' event will fill in the id
})

// Our custom server event
socket.on('connected', ({ clientId }) => {
  clientIdEl.textContent = clientId
  setStatus('online', 'Connected')
})

socket.on('connect_error', (err) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Connection failed: ${err.message}`)
})

socket.on('disconnect', (reason) => {
  clientIdEl.textContent = '—'
  setStatus('offline', `Disconnected (${reason})`)
})

// Manager-level reconnect events
socket.io.on('reconnect_attempt', () => setStatus('connecting', 'Reconnecting…'))
socket.io.on('reconnect', () => setStatus('connecting', 'Reconnected — syncing…'))
socket.io.on('reconnect_failed', () => setStatus('offline', 'Could not reconnect'))

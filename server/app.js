import express from 'express'
import { createServer } from 'node:http'
import { Server } from 'socket.io'
import path from 'node:path'

const app = express()
const server = createServer(app) // the ONE server
const io = new Server(server) // Socket.IO upgrades this same server

const PORT = process.env.PORT || 3000
const clientDir = path.join(import.meta.dirname, '../app')

// Serve index.html, index.js, style.css from /app
app.use(express.static(clientDir))

// Handle Socket.IO connections
io.on('connection', (socket) => {
  console.log(`connected: ${socket.id}`)

  // responed with clientId to the client
  socket.emit('connected', { clientId: socket.id })

  socket.on('disconnect', (reason) => {
    console.log(`disconnected: ${socket.id} (${reason})`)
  })
})

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`)
})

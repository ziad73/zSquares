import { createClient } from 'redis'

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379'

export const redis = createClient({ url: REDIS_URL })

redis.on('error', (error) => {
  console.error(`redis error: ${error.message}`)
})

export const keys = {
  games: () => 'zsquares:games',
  game: (gameId) => `zsquares:game:${gameId}`,
  clients: (gameId) => `zsquares:game:${gameId}:clients`,
  state: (gameId) => `zsquares:game:${gameId}:state`,
  session: (identity) => `zsquares:session:${identity}`,
  expirations: () => 'zsquares:expirations',
}

export async function connectRedis() {
  if (!redis.isOpen) {
    await redis.connect()
  }

  await redis.ping()
  return redis
}

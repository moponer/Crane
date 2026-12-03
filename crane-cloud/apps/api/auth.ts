import 'dotenv/config'
import { Pool } from 'pg'
import { createAuth } from './src/auth.js'
import { loadConfig } from './src/config.js'

const config = loadConfig()
export const auth = createAuth(new Pool({ connectionString: config.databaseUrl }), config)

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32) {
    return process.env.JWT_SECRET;
  }
  // TODO(security): En producción, inyectar JWT_SECRET desde un KMS o gestor de secretos.
  console.warn(
    '[WARN] JWT_SECRET no definido en entorno; generando secreto efímero en memoria para esta instancia.'
  );
  return crypto.randomBytes(32).toString('hex');
}

export const config = {
  // TODO(security): En producción, escuchar detrás de un reverse proxy TLS y no exponer directamente en 0.0.0.0.
  // Habilitado en 0.0.0.0 únicamente para consumo en red local (LAN) durante la hackatón.
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT || 4000),
  jwtSecret: resolveJwtSecret(),
  jwtExpiresIn: '1h',
  allowedOriginPattern:
    /^http:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.\d{1,3}\.\d{1,3}):(3000|3001)$/,
  horizonUrl: 'https://horizon-testnet.stellar.org',
  friendbotUrl: 'https://friendbot.stellar.org',
  dataDir: path.resolve(__dirname, '../.data'),
  foundation: {
    orgName: 'Fundacion Semillas de Amor',
    orgDba: 'Semillas de Amor',
    homeDomain: 'semillasdeamor.org',
    officialEmail: 'transparencia@semillasdeamor.org',
    nit: 'NIT-900123456-7',
    description:
      'Fundacion sin animo de lucro dedicada a la educacion, nutricion y bienestar de la niñez con donaciones trazables en Stellar.',
  },
};

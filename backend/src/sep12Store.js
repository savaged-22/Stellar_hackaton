import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const STORE_FILE = path.join(config.dataDir, 'sep12-customers.json');

export const SEP9_REQUIRED_FIELDS = {
  first_name: {
    type: 'string',
    description: 'Nombre(s) del donante (SEP-9)',
    optional: false,
  },
  last_name: {
    type: 'string',
    description: 'Apellido(s) del donante (SEP-9)',
    optional: false,
  },
  email_address: {
    type: 'string',
    description: 'Correo electronico del donante (SEP-9)',
    optional: false,
  },
  id_type: {
    type: 'string',
    description: 'Tipo de documento (CC, PASSPORT, CE, NIT)',
    choices: ['CC', 'PASSPORT', 'CE', 'NIT'],
    optional: false,
  },
  id_number: {
    type: 'string',
    description: 'Numero de documento de identidad (SEP-9)',
    optional: false,
  },
  country_code: {
    type: 'string',
    description: 'Codigo de pais ISO 3166-1 alpha-2 (ej. CO, MX, US)',
    optional: false,
  },
};

function ensureDataDir() {
  if (!fs.existsSync(config.dataDir)) {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  }
}

function loadStore() {
  ensureDataDir();
  if (!fs.existsSync(STORE_FILE)) {
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

function saveStore(data) {
  ensureDataDir();
  fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2), { mode: 0o600 });
}

export function maskEmail(email = '') {
  const [user, domain] = String(email).split('@');
  if (!user || !domain) return '***';
  const visible = user.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function maskIdNumber(idNumber = '') {
  const clean = String(idNumber);
  if (clean.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

function buildSep12Response(record) {
  const missingFields = {};
  const providedFields = {};

  for (const [key, meta] of Object.entries(SEP9_REQUIRED_FIELDS)) {
    const val = record?.fields?.[key];
    if (val && String(val).trim().length > 0) {
      providedFields[key] = {
        ...meta,
        status: record.status === 'ACCEPTED' ? 'ACCEPTED' : 'PROCESSING',
      };
    } else {
      missingFields[key] = meta;
    }
  }

  const response = {
    id: record?.id || undefined,
    status: record?.status || 'NEEDS_INFO',
    provided_fields: providedFields,
  };

  if (Object.keys(missingFields).length > 0) {
    response.fields = missingFields;
  }

  if (record?.status === 'ACCEPTED') {
    response.message = 'KYC verificado bajo estandar SEP-12. Autorizado para donaciones trazables.';
  } else {
    response.message = 'Completa los campos SEP-9 requeridos para activar tu perfil de donante.';
  }

  return response;
}

export function getCustomerByAccount(account) {
  const store = loadStore();
  const record = store[account] || null;
  return {
    record,
    sep12: buildSep12Response(record),
  };
}

export function getCustomerByShortId(shortId) {
  const store = loadStore();
  for (const record of Object.values(store)) {
    if (record.id && record.id.startsWith(shortId)) {
      return record;
    }
  }
  return null;
}

export function upsertCustomer(account, incomingFields) {
  const store = loadStore();
  const existing = store[account] || {
    id: crypto.randomUUID(),
    account,
    type: 'sep12-donor',
    status: 'NEEDS_INFO',
    fields: {},
    createdAt: new Date().toISOString(),
  };

  const sanitized = { ...existing.fields };
  const allowedKeys = Object.keys(SEP9_REQUIRED_FIELDS);

  for (const key of allowedKeys) {
    if (incomingFields[key] !== undefined && incomingFields[key] !== null) {
      const value = String(incomingFields[key]).trim().slice(0, 120);
      if (value.length > 0) {
        if (key === 'id_type' && !SEP9_REQUIRED_FIELDS.id_type.choices.includes(value)) {
          throw new Error('id_type invalido. Valores permitidos: CC, PASSPORT, CE, NIT.');
        }
        if (key === 'email_address' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
          throw new Error('email_address invalido.');
        }
        if (key === 'country_code' && !/^[A-Z]{2}$/.test(value.toUpperCase())) {
          throw new Error('country_code debe ser ISO-2 (ej. CO, MX, US).');
        }
        sanitized[key] = key === 'country_code' ? value.toUpperCase() : value;
      }
    }
  }

  const allPresent = allowedKeys.every(
    (k) => sanitized[k] && String(sanitized[k]).trim().length > 0
  );

  const updated = {
    ...existing,
    fields: sanitized,
    status: allPresent ? 'ACCEPTED' : 'NEEDS_INFO',
    updatedAt: new Date().toISOString(),
  };

  store[account] = updated;
  saveStore(store);

  return {
    id: updated.id,
    status: updated.status,
    sep12: buildSep12Response(updated),
  };
}

export function deleteCustomer(account) {
  const store = loadStore();
  if (!store[account]) {
    return false;
  }
  delete store[account];
  saveStore(store);
  return true;
}

export function toPublicDonorSummary(record) {
  if (!record) return null;
  return {
    customerId: record.id,
    kycStatus: record.status,
    displayName: `${record.fields.first_name || ''} ${record.fields.last_name || ''}`.trim(),
    maskedEmail: maskEmail(record.fields.email_address),
    idType: record.fields.id_type || '',
    maskedIdNumber: maskIdNumber(record.fields.id_number),
    countryCode: record.fields.country_code || '',
  };
}

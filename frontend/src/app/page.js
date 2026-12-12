'use client';

import { useCallback, useEffect, useState } from 'react';

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || 'http://127.0.0.1:4000';

export default function HomePage() {
  const [kyb, setKyb] = useState(null);
  const [donations, setDonations] = useState([]);
  const [loadingInit, setLoadingInit] = useState(true);

  // Estado de sesión del donante en memoria (nunca en localStorage)
  const [donorWallet, setDonorWallet] = useState(null);
  const [authToken, setAuthToken] = useState('');
  const [sep12Status, setSep12Status] = useState(null);

  // Formulario KYC SEP-12 (campos SEP-9)
  const [kycForm, setKycForm] = useState({
    first_name: '',
    last_name: '',
    email_address: '',
    id_type: 'CC',
    id_number: '',
    country_code: 'CO',
  });

  // Donación
  const [amountXlm, setAmountXlm] = useState('10');
  const [lastTx, setLastTx] = useState(null);

  // Feedback UI
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const loadPublicData = useCallback(async () => {
    try {
      const [kybRes, donRes] = await Promise.all([
        fetch(`${API_BASE}/api/foundation/kyb`),
        fetch(`${API_BASE}/api/donations`),
      ]);
      if (kybRes.ok) setKyb(await kybRes.json());
      if (donRes.ok) {
        const data = await donRes.json();
        setDonations(data.donations || []);
      }
    } catch {
      setErrorMsg('No se pudo conectar con el backend en http://127.0.0.1:4000');
    } finally {
      setLoadingInit(false);
    }
  }, []);

  useEffect(() => {
    loadPublicData();
  }, [loadPublicData]);

  async function handleCreateDonorWallet() {
    setBusy(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const walletRes = await fetch(`${API_BASE}/api/donor/wallet`, {
        method: 'POST',
      });
      const walletData = await walletRes.json();
      if (!walletRes.ok) throw new Error(walletData.error || 'Error creando wallet');

      const tokenRes = await fetch(`${API_BASE}/api/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: walletData.publicKey }),
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok) throw new Error(tokenData.error || 'Error autenticando wallet');

      setDonorWallet(walletData);
      setAuthToken(tokenData.token);

      // Consultar estado inicial en SEP-12
      const sep12Res = await fetch(
        `${API_BASE}/sep12/customer?account=${encodeURIComponent(walletData.publicKey)}`,
        {
          headers: { Authorization: `Bearer ${tokenData.token}` },
        }
      );
      if (sep12Res.ok) {
        setSep12Status(await sep12Res.json());
      }
      setSuccessMsg('Wallet de donante creada y financiada en Stellar Testnet.');
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitKyc(e) {
    e.preventDefault();
    if (!donorWallet || !authToken) return;
    setBusy(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await fetch(`${API_BASE}/sep12/customer`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          account: donorWallet.publicKey,
          ...kycForm,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error en registro KYC SEP-12');
      setSep12Status(data);
      setSuccessMsg('KYC SEP-12 verificado (ACCEPTED). Ya puedes realizar donaciones trazables.');
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDonate(e) {
    e.preventDefault();
    if (!donorWallet || !authToken) return;
    setBusy(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await fetch(`${API_BASE}/api/donations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          donorSecret: donorWallet.secret,
          amountXlm,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error enviando donacion');
      setLastTx(data);
      setSuccessMsg(`Donacion de ${data.amountXlm} XLM enviada con exito en Stellar Testnet.`);
      await loadPublicData();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container">
      <section className="hero">
        <h1>Fundacion Semillas de Amor</h1>
        <p>
          Donaciones trazables en Stellar Testnet con verificacion institucional{' '}
          <strong>KYB (SEP-1 + ManageData on-chain)</strong> e identidad de donantes{' '}
          <strong>KYC (SEP-12)</strong>.
        </p>
      </section>

      {errorMsg && <div className="alert alert-error">{errorMsg}</div>}
      {successMsg && <div className="alert alert-success">{successMsg}</div>}

      {/* SECCION KYB DE LA FUNDACION */}
      <section className="card" style={{ marginBottom: 20 }}>
        <h2>
          <span>1. Verificacion KYB de la Fundacion (Como saber que es real)</span>
          {kyb?.kybVerified ? (
            <span className="badge badge-success">KYB VERIFICADO ON-CHAIN</span>
          ) : (
            <span className="badge badge-warn">CARGANDO...</span>
          )}
        </h2>
        {loadingInit ? (
          <p>Consultando cuenta de la fundacion en Horizon Testnet...</p>
        ) : kyb ? (
          <div>
            <div className="kv">
              <strong>Organizacion:</strong> {kyb.organization} ({kyb.nit})
            </div>
            <div className="kv">
              <strong>Cuenta Stellar:</strong> <span className="mono">{kyb.publicKey}</span>
            </div>
            <div className="kv">
              <strong>Home Domain (SEP-1):</strong> {kyb.homeDomain}
            </div>
            <div className="kv">
              <strong>Saldo actual (Testnet):</strong> {Number(kyb.balanceXlm).toFixed(2)} XLM
            </div>
            <div className="kv" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 10 }}>
              <a href={kyb.stellarTomlUrl} target="_blank" rel="noreferrer">
                Ver /.well-known/stellar.toml (SEP-1)
              </a>
              <a href={kyb.explorerUrl} target="_blank" rel="noreferrer">
                Verificar cuenta en Stellar Expert (Testnet)
              </a>
            </div>
          </div>
        ) : (
          <p>No se pudo cargar la informacion KYB.</p>
        )}
      </section>

      {/* FLUJO DEL DONANTE: WALLET + SEP-12 KYC + DONACION */}
      <div className="grid">
        <section className="card">
          <h2>
            <span>2. KYC del Donante (SEP-12)</span>
            {sep12Status?.status === 'ACCEPTED' ? (
              <span className="badge badge-success">ACCEPTED</span>
            ) : sep12Status ? (
              <span className="badge badge-warn">{sep12Status.status}</span>
            ) : (
              <span className="badge badge-warn">SIN WALLET</span>
            )}
          </h2>

          {!donorWallet ? (
            <div>
              <p style={{ fontSize: '0.9rem', color: 'var(--muted)' }}>
                Genera una cuenta de donante en Stellar Testnet (financiada con Friendbot) para
                completar tu KYC bajo el estandar SEP-12.
              </p>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={handleCreateDonorWallet}
              >
                {busy ? 'Creando cuenta...' : 'Crear Wallet de Donante (Testnet)'}
              </button>
            </div>
          ) : (
            <div>
              <div className="kv" style={{ marginBottom: 12 }}>
                <strong>Tu cuenta:</strong>{' '}
                <span className="mono">{donorWallet.publicKey}</span>
              </div>

              <form onSubmit={handleSubmitKyc}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="first_name">Nombre (SEP-9)</label>
                    <input
                      id="first_name"
                      required
                      value={kycForm.first_name}
                      onChange={(e) => setKycForm({ ...kycForm, first_name: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="last_name">Apellido (SEP-9)</label>
                    <input
                      id="last_name"
                      required
                      value={kycForm.last_name}
                      onChange={(e) => setKycForm({ ...kycForm, last_name: e.target.value })}
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="email_address">Correo electronico (SEP-9)</label>
                  <input
                    id="email_address"
                    type="email"
                    required
                    value={kycForm.email_address}
                    onChange={(e) => setKycForm({ ...kycForm, email_address: e.target.value })}
                  />
                </div>

                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="id_type">Tipo de documento</label>
                    <select
                      id="id_type"
                      value={kycForm.id_type}
                      onChange={(e) => setKycForm({ ...kycForm, id_type: e.target.value })}
                    >
                      <option value="CC">CC</option>
                      <option value="PASSPORT">PASSPORT</option>
                      <option value="CE">CE</option>
                      <option value="NIT">NIT</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="id_number">Numero de documento</label>
                    <input
                      id="id_number"
                      required
                      value={kycForm.id_number}
                      onChange={(e) => setKycForm({ ...kycForm, id_number: e.target.value })}
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="country_code">Pais (ISO-2)</label>
                  <input
                    id="country_code"
                    maxLength={2}
                    required
                    value={kycForm.country_code}
                    onChange={(e) =>
                      setKycForm({ ...kycForm, country_code: e.target.value.toUpperCase() })
                    }
                  />
                </div>

                <button type="submit" className="btn" disabled={busy}>
                  {busy ? 'Enviando a SEP-12...' : 'Guardar y Verificar KYC (PUT /sep12/customer)'}
                </button>
              </form>
            </div>
          )}
        </section>

        <section className="card">
          <h2>
            <span>3. Enviar Donacion Trazable</span>
            <span className="badge badge-success">XLM Testnet</span>
          </h2>
          <p style={{ fontSize: '0.9rem', color: 'var(--muted)' }}>
            Cada donacion incluye un <strong>Memo on-chain</strong> vinculado a tu ID KYC de
            SEP-12 para garantizar trazabilidad publica sin exponer datos personales sensibles.
          </p>

          <form onSubmit={handleDonate}>
            <div className="field">
              <label htmlFor="amountXlm">Monto a donar (XLM)</label>
              <input
                id="amountXlm"
                type="number"
                min="1"
                max="10000"
                step="0.5"
                required
                value={amountXlm}
                onChange={(e) => setAmountXlm(e.target.value)}
              />
            </div>

            <button
              type="submit"
              className="btn"
              disabled={busy || sep12Status?.status !== 'ACCEPTED'}
            >
              {busy ? 'Enviando a Stellar...' : 'Donar a Semillas de Amor'}
            </button>
          </form>

          {lastTx && (
            <div className="alert alert-success" style={{ marginTop: 14 }}>
              <div>
                <strong>Transaccion confirmada!</strong> Memo: <span className="mono">{lastTx.memo}</span>
              </div>
              <a href={lastTx.explorerUrl} target="_blank" rel="noreferrer">
                Ver hash en Stellar Expert
              </a>
            </div>
          )}
        </section>
      </div>

      {/* EXPLORADOR DE DONACIONES TRAZABLES */}
      <section className="card">
        <h2>
          <span>4. Historial Publico de Donaciones Trazables (Horizon Testnet)</span>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={loadPublicData}
            disabled={busy}
          >
            Actualizar
          </button>
        </h2>

        {donations.length === 0 ? (
          <p style={{ color: 'var(--muted)' }}>
            Aun no hay donaciones registradas en Testnet. Realiza la primera arriba.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Donante (KYC SEP-12)</th>
                  <th>Monto</th>
                  <th>Memo On-Chain</th>
                  <th>Prueba Blockchain</th>
                </tr>
              </thead>
              <tbody>
                {donations.map((d) => (
                  <tr key={d.id}>
                    <td>{new Date(d.createdAt).toLocaleString()}</td>
                    <td>
                      {d.donorKyc ? (
                        <div>
                          <strong>{d.donorKyc.displayName}</strong>{' '}
                          <span className="badge badge-success">KYC</span>
                          <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                            {d.donorKyc.idType} {d.donorKyc.maskedIdNumber} · {d.donorKyc.maskedEmail}
                          </div>
                        </div>
                      ) : (
                        <span className="mono">{d.from.slice(0, 10)}...</span>
                      )}
                    </td>
                    <td>
                      <strong>{Number(d.amount).toFixed(2)} {d.asset}</strong>
                    </td>
                    <td className="mono">{d.memo || '—'}</td>
                    <td>
                      <a href={d.explorerUrl} target="_blank" rel="noreferrer">
                        {d.hash.slice(0, 10)}...
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}

import './globals.css';

export const metadata = {
  title: 'Fundacion Semillas de Amor — Donaciones Trazables en Stellar',
  description:
    'Plataforma de donaciones trazables con verificacion KYB (SEP-1) y KYC de donantes (SEP-12) en Stellar Testnet.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}

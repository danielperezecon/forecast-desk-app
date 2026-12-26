import './desk.css'
export const metadata = {
  title: 'Forecast Desk • Commitment review',
  description: 'Local synthetic usage and quote review.',
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}

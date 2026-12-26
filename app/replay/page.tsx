import ImportDesk from './import-desk.tsx'
import './replay.css'

export const metadata = { title: 'Replay usage • Forecast Desk' }

export default function ReplayPage() {
  return (
    <>
      <header>
        <div className="bound row">
          <div className="brand">Forecast Desk</div>
          <a className="lab-link" href="/">Back to review</a>
        </div>
      </header>
      <main className="bound replay">
        <div className="title">
          <div className="over">Historical replay · Synthetic data only</div>
          <h1>Replay usage</h1>
          <p>Compare the first 20 days with later corrections. Files stay in this tab and never change saved reviews.</p>
        </div>
        <ImportDesk />
      </main>
    </>
  )
}

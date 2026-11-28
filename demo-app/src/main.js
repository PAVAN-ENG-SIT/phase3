const root = document.querySelector('#app')
if (root) {
  root.innerHTML = `
    <h1>NIDAMS Hybrid Demo Site</h1>
    <p>Static Vite build deployed via ECS Fargate, S3, and Local Edge Proxy.</p>
    <button id="ping-btn" type="button">Check Status</button>
    <span id="status-text">Ready</span>
  `
  const btn = document.querySelector('#ping-btn')
  const txt = document.querySelector('#status-text')
  btn?.addEventListener('click', () => {
    if (txt) txt.textContent = 'Demo active'
  })
}

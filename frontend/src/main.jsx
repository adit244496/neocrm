import React from 'react'
import ReactDOM from 'react-dom/client'
// Global tokens and base element styles first, so every component stylesheet
// (pulled in through App) loads after them and its overrides win ties.
import './index.css'
import App from './App.jsx'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

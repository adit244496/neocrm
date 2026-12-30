import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle, Check, KeyRound, Lock, RefreshCw, Sparkles, Trash2,
} from 'lucide-react';
import api, { errorMessage } from '../api';
import './BrsPages.css';

/*
 * AI Settings (admin): the single-file BRS tool's "Settings & API keys" page,
 * moved into Administration. Keys are now saved on the server, encrypted,
 * and every user's reconciliation runs through them -- so only an admin can
 * see this page, and no endpoint ever returns a saved key, not even masked.
 */

const CLAUDE_MODELS = [
  ['claude-opus-5-5', 'Opus 5.5 · recommended'],
  ['claude-sonnet-5-5', 'Sonnet 5.5 · faster, cheaper'],
  ['claude-fable-5-2', 'Fable 5.2 · most capable'],
];
const EFFORTS = [['medium', 'Medium'], ['high', 'High · recommended'], ['xhigh', 'Extra high'], ['max', 'Max']];

const when = (iso) => (iso
  ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '');

function KeyCard({ provider, title, hint, placeholder, info, onChange, children }) {
  const [value, setValue] = useState('');
  const [msg, setMsg] = useState(null);   // { kind: 'ok' | 'err', text }
  const [busy, setBusy] = useState(false);
  const saved = info?.saved;

  const act = async (fn) => {
    setBusy(true);
    setMsg(null);
    try { await fn(); } catch (err) { setMsg({ kind: 'err', text: errorMessage(err, 'That did not work.') }); }
    setBusy(false);
  };

  const save = () => act(async () => {
    const res = await api.put(`/settings/ai/keys/${provider}`, { key: value });
    setValue('');
    onChange(res.data);
    const shape = provider === 'claude' ? 'sk-ant-' : 'AIza';
    setMsg(value.trim().startsWith(shape)
      ? { kind: 'ok', text: 'Saved. The key is now hidden.' }
      : { kind: 'err', text: `Saved, but ${title} keys usually start with ${shape}. Use Test to check it.` });
  });

  const remove = () => {
    // eslint-disable-next-line no-alert
    if (!window.confirm(`Remove the saved ${title} API key? Reconciliations on ${title} stop working for everyone until a new key is saved.`)) return;
    act(async () => {
      const res = await api.delete(`/settings/ai/keys/${provider}`);
      onChange(res.data);
      setMsg({ kind: 'ok', text: 'Key removed.' });
    });
  };

  const test = () => act(async () => {
    setMsg({ kind: '', text: 'Testing…' });
    const res = await api.post(`/settings/ai/test/${provider}`);
    setMsg({ kind: 'ok', text: res.data.message });
    if (res.data.models) onChange(null, res.data);
  });

  return (
    <section className="card brs-card ai-key-card">
      <div className="ai-key-head">
        <div className={`ai-key-icon ${provider}`}><Sparkles /></div>
        <div>
          <h2>{title}</h2>
          <p>{hint}</p>
        </div>
        <span className={`brs-chip ${saved ? (info.readable ? 'good' : 'warn') : ''}`}>
          {saved ? (info.readable ? <><Check />Key saved</> : <><AlertTriangle />Re-enter key</>) : 'Not set'}
        </span>
      </div>

      <div className={`ai-saved${saved ? '' : ' none'}`}>
        {saved ? <Lock /> : <KeyRound />}
        <div>
          {saved
            ? (
              <>
                <b>{info.readable ? 'Key saved' : 'Saved key can no longer be read'}</b>
                <div className="muted">
                  {info.readable
                    ? `Encrypted on the server · set by ${info.updatedBy || 'an admin'} · ${when(info.updatedAt)}`
                    : 'The server’s SECRET_KEY has changed since it was saved. Paste the key again.'}
                </div>
              </>
            )
            : 'No key saved yet'}
        </div>
        {saved && info.readable && <span className="ai-mask">••••••••••••</span>}
      </div>

      <label htmlFor={`key-${provider}`}>{saved ? 'Replace key' : 'Add key'}</label>
      <input
        id={`key-${provider}`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        onChange={(e) => { setValue(e.target.value); setMsg(null); }}
        onKeyDown={(e) => { if (e.key === 'Enter' && value.trim()) save(); }}
      />
      <div className="brs-row brs-mt-sm">
        <button type="button" className="btn btn-primary" disabled={!value.trim() || busy} onClick={save}><Lock />Save key</button>
        <button type="button" className="btn btn-outline" disabled={!saved || !info.readable || busy} onClick={test}>
          <RefreshCw />{provider === 'gemini' ? 'Test & load models' : 'Test connection'}
        </button>
        <button type="button" className="btn btn-danger" disabled={!saved || busy} onClick={remove}><Trash2 />Remove</button>
      </div>
      <div className={`ai-msg ${msg?.kind || ''}`}>{msg?.text || ''}</div>
      {children}
    </section>
  );
}

const AiSettingsPage = () => {
  const [settings, setSettings] = useState(null);
  const [geminiModels, setGeminiModels] = useState([]);
  const [geminiDraft, setGeminiDraft] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  const apply = useCallback((data) => {
    setSettings(data);
    setGeminiDraft(data.geminiModel);
  }, []);

  useEffect(() => {
    api.get('/settings/ai')
      .then((res) => apply(res.data))
      .catch((err) => setError(errorMessage(err, 'Could not load the AI settings.')));
  }, [apply]);

  const update = async (values) => {
    setError('');
    setSaved('');
    try {
      const res = await api.put('/settings/ai', values);
      apply(res.data);
      setSaved('Saved.');
    } catch (err) {
      setError(errorMessage(err, 'Could not save the AI settings.'));
    }
  };

  // KeyCard reports either a full settings payload, or a Gemini test result
  // carrying the model list and possibly a newly chosen model.
  const onKeyChange = (data, test) => {
    if (data) apply(data);
    if (test) {
      setGeminiModels(test.models || []);
      setSettings((s) => ({ ...s, geminiModel: test.geminiModel }));
      setGeminiDraft(test.geminiModel);
    }
  };

  const saveGeminiModel = () => {
    const model = geminiDraft.trim().replace(/^models\//, '');
    if (model && model !== settings.geminiModel) update({ geminiModel: model });
  };

  return (
    <>
      <header className="dash-topbar">
        <div className="dash-breadcrumb">
          <KeyRound />
          <span className="dash-file">AI Settings</span>
          <span className="badge">BRS Reconciliation</span>
        </div>
      </header>

      <div className="dash-body brs-body">
        <p className="brs-intro">
          Add a Claude key, a Gemini key, or both. They power the BRS Reconciliation tool for every user;
          users choose between the engines that have a key, starting from the default engine below.
        </p>

        {error && <div className="banner error"><AlertTriangle /><span>{error}</span></div>}
        {saved && (
          <div className="banner success">
            <Check /><span>{saved}</span>
            <button type="button" className="banner-dismiss" onClick={() => setSaved('')}>Dismiss</button>
          </div>
        )}

        {settings && (
          <>
            <section className="card brs-card">
              <div className="ai-default-row">
                <div>
                  <h2>Default engine</h2>
                  <p className="muted">Pre-selected on the Reconcile page when it has a key.</p>
                </div>
                <div className="segmented">
                  {[['claude', 'Claude'], ['gemini', 'Gemini']].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={settings.defaultProvider === key ? 'active' : ''}
                      onClick={() => update({ defaultProvider: key })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <div className="brs-grid2">
              <KeyCard
                provider="claude"
                title="Anthropic Claude"
                hint={<>From platform.claude.com · starts with <code>sk-ant-</code></>}
                placeholder="Paste a Claude API key (sk-ant-…)"
                info={settings.keys.claude}
                onChange={onKeyChange}
              >
                <div className="brs-field">
                  <label htmlFor="ai-claude-model">Model</label>
                  <select id="ai-claude-model" value={settings.claudeModel} onChange={(e) => update({ claudeModel: e.target.value })}>
                    {CLAUDE_MODELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </div>
                <div className="brs-grid2">
                  <div className="brs-field">
                    <label htmlFor="ai-claude-effort">Effort</label>
                    <select id="ai-claude-effort" value={settings.claudeEffort} onChange={(e) => update({ claudeEffort: e.target.value })}>
                      {EFFORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </div>
                  <div className="brs-field">
                    <label htmlFor="ai-claude-fallback">Refusal fallback</label>
                    <select
                      id="ai-claude-fallback"
                      value={settings.claudeFallback ? 'on' : 'off'}
                      onChange={(e) => update({ claudeFallback: e.target.value === 'on' })}
                    >
                      <option value="on">On</option>
                      <option value="off">Off</option>
                    </select>
                  </div>
                </div>
              </KeyCard>

              <KeyCard
                provider="gemini"
                title="Google Gemini"
                hint={<>From aistudio.google.com · starts with <code>AIza</code></>}
                placeholder="Paste a Gemini API key (AIza…)"
                info={settings.keys.gemini}
                onChange={onKeyChange}
              >
                <div className="brs-field">
                  <label htmlFor="ai-gemini-model">Model</label>
                  <input
                    id="ai-gemini-model"
                    type="text"
                    list="ai-gemini-models"
                    spellCheck={false}
                    value={geminiDraft}
                    onChange={(e) => setGeminiDraft(e.target.value)}
                    onBlur={saveGeminiModel}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveGeminiModel(); }}
                  />
                  <datalist id="ai-gemini-models">{geminiModels.map((m) => <option key={m} value={m} />)}</datalist>
                  <div className="muted brs-mt-sm ai-hint">
                    Click “Test &amp; load models” to list the models the key can use. A “pro” model is recommended.
                  </div>
                </div>
              </KeyCard>
            </div>

            <div className="banner info">
              <Lock />
              <span>
                Once saved, a key is never shown again — not to admins, not to anyone. It is encrypted on the
                server with a key derived from the backend&rsquo;s <code>SECRET_KEY</code>, and used only to call the
                provider from the server. To change a key, paste a new one and click <b>Save key</b>. Use keys
                reserved for this tool.
              </span>
            </div>
          </>
        )}
      </div>
    </>
  );
};

export default AiSettingsPage;

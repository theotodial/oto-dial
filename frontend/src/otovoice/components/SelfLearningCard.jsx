import { useCallback, useEffect, useState } from 'react';
import { Brain, Check, X, Loader2, RefreshCw, AlertTriangle } from 'lucide-react';
import { listKbSuggestions, approveKbSuggestion, dismissKbSuggestion } from '../api';
import { errMsg } from './ui';

// "Self-Learning Suggestions": knowledge gaps Nemotron found in real calls. Nothing goes live until approved.
export default function SelfLearningCard({ agentId, enabled, onApproved, toast }) {
  const [state, setState] = useState({ loading: true, suggestions: [], nimConfigured: true, approvedCount: 0 });
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState(null);

  const load = useCallback(async () => {
    if (!agentId) return;
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await listKbSuggestions(agentId);
      const suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
      setState({ loading: false, suggestions, nimConfigured: data.nimConfigured !== false, approvedCount: data.approvedCount || 0 });
      setDrafts(Object.fromEntries(suggestions.map((s) => [s.id, { question: s.question, answer: s.answer }])));
    } catch (err) {
      setState((s) => ({ ...s, loading: false }));
      toast?.(errMsg(err, 'Failed to load suggestions'), 'error');
    }
  }, [agentId, toast]);

  useEffect(() => { load(); }, [load]);

  const approve = async (s) => {
    setBusy(s.id);
    try {
      const res = await approveKbSuggestion(s.id, drafts[s.id] || {});
      setState((st) => ({ ...st, suggestions: st.suggestions.filter((x) => x.id !== s.id), approvedCount: st.approvedCount + 1 }));
      onApproved?.(res.agent);
      toast?.('Added to the knowledge base');
    } catch (err) {
      toast?.(errMsg(err, 'Could not approve'), 'error');
    } finally {
      setBusy(null);
    }
  };

  const dismiss = async (s) => {
    setBusy(s.id);
    try {
      await dismissKbSuggestion(s.id);
      setState((st) => ({ ...st, suggestions: st.suggestions.filter((x) => x.id !== s.id) }));
    } catch (err) {
      toast?.(errMsg(err, 'Could not dismiss'), 'error');
    } finally {
      setBusy(null);
    }
  };

  const updates = state.suggestions.filter((s) => s.kind === 'kb_update');
  const objections = state.suggestions.filter((s) => s.kind === 'objection');

  return (
    <div className="ov-card-alt" style={{ padding: 14 }}>
      <div className="flex items-center justify-between gap-2 flex-wrap" style={{ marginBottom: 10 }}>
        <div className="flex items-center gap-2">
          <span className="ov-icon-tile" style={{ width: 30, height: 30, borderRadius: 9 }}><Brain size={15} /></span>
          <div>
            <div style={{ fontWeight: 650, fontSize: 14 }}>Self-Learning Suggestions</div>
            <div className="ov-text-muted" style={{ fontSize: 12 }}>
              Questions callers asked that the agent couldn't answer. Review, edit, then approve. Nothing is added automatically.
              {state.approvedCount ? ` · ${state.approvedCount} approved so far` : ''}
            </div>
          </div>
        </div>
        <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={load} disabled={state.loading}>
          {state.loading ? <Loader2 className="ov-spin" /> : <RefreshCw />} Refresh
        </button>
      </div>

      {!enabled && (
        <div className="ov-text-muted" style={{ fontSize: 12.5, marginBottom: 8 }}>Self-learning is off for this agent. Turn it on in Knowledge &amp; learning, then save.</div>
      )}
      {enabled && !state.nimConfigured && (
        <div className="flex items-center gap-2" style={{ fontSize: 12.5, marginBottom: 8, color: 'var(--ov-warning-text, #b45309)' }}>
          <AlertTriangle size={14} /> Post-call analysis key is not configured, so no new suggestions will appear.
        </div>
      )}

      {state.loading ? null : updates.length === 0 && objections.length === 0 ? (
        <div className="ov-text-muted" style={{ fontSize: 13, padding: '6px 0' }}>No suggestions yet. They show up here after real calls end.</div>
      ) : (
        <div className="flex flex-col gap-3">
          {updates.map((s) => {
            const d = drafts[s.id] || { question: s.question, answer: s.answer };
            const needsFill = /\[[^\]]{1,40}\]/.test(d.answer || '');
            return (
              <div key={s.id} className="ov-card" style={{ padding: 12 }}>
                <input className="ov-input" style={{ fontWeight: 600, marginBottom: 6 }} value={d.question}
                  onChange={(e) => setDrafts((p) => ({ ...p, [s.id]: { ...d, question: e.target.value } }))} aria-label="Question" />
                <textarea className="ov-textarea" style={{ minHeight: 64, fontSize: 13 }} value={d.answer}
                  onChange={(e) => setDrafts((p) => ({ ...p, [s.id]: { ...d, answer: e.target.value } }))} aria-label="Answer" />
                {needsFill && <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 4 }}>Replace the [bracketed] parts with your clinic's real details before approving.</div>}
                <div className="flex gap-2 flex-wrap" style={{ marginTop: 8 }}>
                  <button type="button" className="ov-btn-primary ov-btn-sm" disabled={busy === s.id || needsFill || !d.question?.trim() || !d.answer?.trim()} onClick={() => approve(s)}>
                    {busy === s.id ? <Loader2 className="ov-spin" /> : <Check />} Approve & Add to Knowledge Base
                  </button>
                  <button type="button" className="ov-btn-ghost ov-btn-sm" disabled={busy === s.id} onClick={() => dismiss(s)}>
                    <X /> Dismiss
                  </button>
                </div>
              </div>
            );
          })}
          {objections.length > 0 && (
            <div>
              <div className="ov-label" style={{ marginBottom: 6 }}>Common objections heard</div>
              <div className="flex flex-wrap gap-2">
                {objections.map((o) => (
                  <span key={o.id} className="ov-badge-neutral flex items-center gap-1">
                    {o.question}
                    <button type="button" aria-label="Dismiss" onClick={() => dismiss(o)} disabled={busy === o.id}
                      style={{ background: 'none', border: 0, color: 'inherit', cursor: 'pointer', padding: 0, display: 'inline-flex' }}><X size={12} /></button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

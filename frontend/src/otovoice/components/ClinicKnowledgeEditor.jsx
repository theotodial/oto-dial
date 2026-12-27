import { Plus, Trash2, BookOpen } from 'lucide-react';

// Built-in Q&A knowledge (OtoDental dental FAQs + approved self-learning entries). Always in the live prompt.
export default function ClinicKnowledgeEditor({ faqs = [], onChange }) {
  const list = Array.isArray(faqs) ? faqs : [];
  const update = (i, patch) => onChange(list.map((f, idx) => (idx === i ? { ...f, ...patch } : f)));
  const remove = (i) => onChange(list.filter((_, idx) => idx !== i));
  const add = () => onChange([...list, { id: `faq-${Date.now()}`, topic: '', question: '', answer: '', source: 'manual' }]);
  const topics = [...new Set(list.map((f) => f.topic || 'General'))];

  return (
    <div className="ov-card-alt" style={{ padding: 14 }}>
      <div className="flex items-center justify-between gap-2 flex-wrap" style={{ marginBottom: 10 }}>
        <div className="flex items-center gap-2">
          <span className="ov-icon-tile" style={{ width: 30, height: 30, borderRadius: 9 }}><BookOpen size={15} /></span>
          <div>
            <div style={{ fontWeight: 650, fontSize: 14 }}>Knowledge base answers</div>
            <div className="ov-text-muted" style={{ fontSize: 12 }}>The agent answers from these and never guesses. You can use variables like {'{{ongoing_promotions}}'}.</div>
          </div>
        </div>
        <button type="button" className="ov-btn-secondary ov-btn-sm" onClick={add}><Plus /> Add Q&amp;A</button>
      </div>
      {list.length === 0 ? (
        <div className="ov-text-muted" style={{ fontSize: 13 }}>No answers yet. Add the questions your callers ask most.</div>
      ) : (
        topics.map((topic) => (
          <div key={topic} style={{ marginBottom: 12 }}>
            <div className="ov-label" style={{ marginBottom: 6 }}>{topic}</div>
            <div className="flex flex-col gap-2">
              {list.map((f, i) => ((f.topic || 'General') !== topic ? null : (
                <div key={f.id || i} className="ov-card" style={{ padding: 10 }}>
                  <div className="flex gap-2 items-start">
                    <input className="ov-input" style={{ fontWeight: 600 }} value={f.question} placeholder="Question callers ask"
                      onChange={(e) => update(i, { question: e.target.value })} aria-label="Question" />
                    <button type="button" className="ov-icon-btn" title="Remove" onClick={() => remove(i)}><Trash2 /></button>
                  </div>
                  <textarea className="ov-textarea" style={{ minHeight: 56, fontSize: 13, marginTop: 6 }} value={f.answer} placeholder="How the clinic answers"
                    onChange={(e) => update(i, { answer: e.target.value })} aria-label="Answer" />
                  <div className="flex gap-2 items-center" style={{ marginTop: 6 }}>
                    <input className="ov-input" style={{ maxWidth: 260, fontSize: 12.5 }} value={f.topic || ''} placeholder="Topic"
                      onChange={(e) => update(i, { topic: e.target.value })} aria-label="Topic" />
                    {f.source === 'self_learning' && <span className="ov-badge-info" style={{ fontSize: 11 }}>Learned from calls</span>}
                  </div>
                </div>
              )))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

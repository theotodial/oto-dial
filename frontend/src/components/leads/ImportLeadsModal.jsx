import { useEffect, useMemo, useRef, useState } from 'react';
import API from '../../api';
import { inputCls, btnPrimary, btnGhost, fmtPhone } from './leadUtils';

const FIELD_LABELS = [
  ['name', 'Full name'],
  ['firstName', 'First name'],
  ['lastName', 'Last name'],
  ['phone', 'Phone *'],
  ['email', 'Email'],
  ['productInterest', 'Product interest'],
  ['city', 'City'],
  ['state', 'State'],
  ['notes', 'Notes'],
];
const MAX_BYTES = 5 * 1024 * 1024;

function Steps({ step }) {
  const labels = ['Source', 'Map columns', 'Assign', 'Done'];
  return (
    <ol className="mt-4 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide">
      {labels.map((l, i) => (
        <li key={l} className={`flex items-center gap-2 ${i <= step ? 'text-indigo-600 dark:text-indigo-300' : 'text-gray-400 dark:text-slate-500'}`}>
          <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${i <= step ? 'bg-indigo-600 text-white' : 'bg-gray-200 text-gray-500 dark:bg-slate-700 dark:text-slate-400'}`}>{i + 1}</span>
          <span className="hidden sm:inline">{l}</span>
          {i < labels.length - 1 && <span className="h-px w-4 bg-gray-300 dark:bg-slate-600 sm:w-6" />}
        </li>
      ))}
    </ol>
  );
}

const readFile = (file, asText) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('Could not read the file.'));
    r.onload = () => resolve(asText ? String(r.result || '') : String(r.result || '').split(',')[1] || '');
    if (asText) r.readAsText(file);
    else r.readAsDataURL(file);
  });

export default function ImportLeadsModal({ open, onClose, onImported, initial = null }) {
  const [step, setStep] = useState(0);
  const [srcTab, setSrcTab] = useState('file');
  const [sheetUrl, setSheetUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState(initial);
  const [fields, setFields] = useState(initial?.suggestedMapping || {});
  const [custom, setCustom] = useState({}); // column -> key ('' = not kept)
  const [mappings, setMappings] = useState([]);
  const [mappingId, setMappingId] = useState('');
  const [saveAs, setSaveAs] = useState('');
  const [team, setTeam] = useState([]);
  const [assignMode, setAssignMode] = useState('none');
  const [assignIds, setAssignIds] = useState([]);
  const [duplicates, setDuplicates] = useState('update');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const fileRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setStep(initial ? 1 : 0);
    setParsed(initial);
    setFields(initial?.suggestedMapping || {});
    setCustom({});
    setResult(null);
    setError('');
    setMappingId('');
    setSaveAs('');
    setAssignMode('none');
    setAssignIds([]);
    Promise.all([API.get('/api/leads/mappings'), API.get('/api/leads/assignees')]).then(([m, a]) => {
      if (m?.data?.success) setMappings(m.data.mappings || []);
      if (a?.data?.success) setTeam(a.data.assignees || []);
    });
  }, [open, initial]);

  const headers = parsed?.headers || [];
  const mappedCols = useMemo(() => new Set(Object.values(fields).filter(Boolean)), [fields]);
  const otherCols = headers.filter((h) => !mappedCols.has(h));

  if (!open) return null;

  const parse = async (payload) => {
    setBusy(true);
    setError('');
    const res = await API.post('/api/leads/import/parse', payload, { timeout: 60000 });
    setBusy(false);
    if (!res?.data?.success) {
      setError(res?.data?.error || res?.error || 'Could not read that file.');
      return;
    }
    setParsed(res.data);
    setFields(res.data.suggestedMapping || {});
    setCustom({});
    setStep(1);
  };

  const onFile = async (file) => {
    if (!file) return;
    setError('');
    const name = file.name || 'file';
    const ext = name.toLowerCase().split('.').pop();
    if (file.size > MAX_BYTES) return setError('File is too large (5 MB max).');
    if (ext === 'xls') return setError('Old .xls files are not supported. In Excel, choose File > Save As > Excel Workbook (.xlsx) or CSV.');
    if (!['csv', 'txt', 'xlsx', 'tsv'].includes(ext)) return setError('Choose a .csv or .xlsx file.');
    setFileName(name);
    try {
      if (ext === 'xlsx') await parse({ kind: 'xlsx', data: await readFile(file, false) });
      else await parse({ kind: 'csv', text: await readFile(file, true) });
    } catch (e) {
      setError(e.message || 'Could not read the file.');
    }
  };

  const applyMapping = (id) => {
    setMappingId(id);
    const m = mappings.find((x) => x._id === id);
    if (!m) return;
    const f = {};
    for (const [k, v] of Object.entries(m.fields || {})) if (headers.includes(v)) f[k] = v;
    setFields(f);
    const c = {};
    for (const cf of m.customFields || []) if (headers.includes(cf.column)) c[cf.column] = cf.key;
    setCustom(c);
    setSaveAs(m.name);
  };

  const preview = (parsed?.rows || []).slice(0, 3).map((r) => ({
    name: (fields.name ? r[fields.name] : [fields.firstName && r[fields.firstName], fields.lastName && r[fields.lastName]].filter(Boolean).join(' ')) || '—',
    phone: fields.phone ? r[fields.phone] : '',
    interest: fields.productInterest ? r[fields.productInterest] : '',
    place: [fields.city && r[fields.city], fields.state && r[fields.state]].filter(Boolean).join(', '),
  }));

  const doImport = async () => {
    setBusy(true);
    setError('');
    const customFields = Object.entries(custom).filter(([, k]) => k).map(([column, key]) => ({ column, key }));
    const res = await API.post(
      '/api/leads/import',
      {
        rows: parsed.rows,
        fields,
        customFields,
        duplicates,
        assign: { mode: assignMode, userIds: assignMode === 'single' ? assignIds.slice(0, 1) : assignIds },
        saveMappingAs: saveAs.trim() || undefined,
      },
      { timeout: 120000 }
    );
    setBusy(false);
    if (!res?.data?.success) {
      setError(res?.data?.error || res?.error || 'Import failed.');
      return;
    }
    setResult(res.data);
    setStep(3);
    onImported?.(res.data);
  };

  const toggleAssignee = (id) => setAssignIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl dark:bg-slate-900">
        <div className="border-b border-gray-100 px-5 pb-4 pt-5 dark:border-slate-800">
          <div className="flex items-start justify-between">
            <div>
              <h3 id="import-title" className="text-lg font-semibold text-gray-900 dark:text-white">Import leads</h3>
              <p className="text-sm text-gray-500 dark:text-slate-400">CSV, Excel (.xlsx) or a Google Sheets link · up to 5,000 rows</p>
            </div>
            <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-slate-800">
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <Steps step={step} />
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {step === 0 && (
            <div>
              <div className="inline-flex rounded-xl bg-gray-100 p-1 dark:bg-slate-800">
                {[['file', 'Upload file'], ['gsheet', 'Google Sheets']].map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setSrcTab(k)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${srcTab === k ? 'bg-white text-gray-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-gray-500 dark:text-slate-400'}`}>
                    {l}
                  </button>
                ))}
              </div>
              {srcTab === 'file' ? (
                <label
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    onFile(e.dataTransfer.files?.[0]);
                  }}
                  className="mt-4 flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-gray-300 px-6 py-10 text-center hover:border-indigo-400 hover:bg-indigo-50/40 dark:border-slate-600 dark:hover:border-indigo-400 dark:hover:bg-indigo-500/5"
                >
                  <svg className="h-10 w-10 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1M16 8l-4-4m0 0L8 8m4-4v12" /></svg>
                  <span className="mt-3 text-sm font-semibold text-gray-900 dark:text-white">{busy ? 'Reading…' : fileName || 'Drop a file here or tap to choose'}</span>
                  <span className="mt-1 text-xs text-gray-500 dark:text-slate-400">.csv or .xlsx · first row must be column names · 5 MB max</span>
                  <input ref={fileRef} type="file" accept=".csv,.xlsx,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
                </label>
              ) : (
                <form
                  className="mt-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    parse({ kind: 'gsheet', url: sheetUrl.trim() });
                  }}
                >
                  <label className="text-xs font-medium text-gray-600 dark:text-slate-300">
                    Google Sheets link
                    <input value={sheetUrl} onChange={(e) => setSheetUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" className={`${inputCls} mt-1`} />
                  </label>
                  <p className="mt-2 text-xs text-gray-500 dark:text-slate-400">The sheet must be shared as "Anyone with the link can view" or published to the web (File › Share › Publish to web › CSV). We read the first tab, or the tab in the link.</p>
                  <button type="submit" disabled={busy || !sheetUrl.trim()} className={`${btnPrimary} mt-4`}>{busy ? 'Loading…' : 'Load sheet'}</button>
                </form>
              )}
            </div>
          )}

          {step === 1 && parsed && (
            <div>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <p className="flex-1 text-sm text-gray-600 dark:text-slate-300">
                  <span className="font-semibold text-gray-900 dark:text-white">{parsed.totalRows.toLocaleString()}</span> rows · {headers.length} columns. Match your columns to lead fields.
                </p>
                {mappings.length > 0 && (
                  <label className="text-xs font-medium text-gray-600 dark:text-slate-300 sm:w-56">
                    Saved mapping
                    <select value={mappingId} onChange={(e) => applyMapping(e.target.value)} className={`${inputCls} mt-1 py-2`}>
                      <option value="">Choose…</option>
                      {mappings.map((m) => (
                        <option key={m._id} value={m._id}>{m.name}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {FIELD_LABELS.map(([k, l]) => (
                  <label key={k} className="text-xs font-medium text-gray-600 dark:text-slate-300">
                    {l}
                    <select value={fields[k] || ''} onChange={(e) => setFields((f) => ({ ...f, [k]: e.target.value || undefined }))} className={`${inputCls} mt-1 py-2 ${k === 'phone' && !fields.phone ? 'ring-2 ring-rose-400' : ''}`}>
                      <option value="">— Not mapped —</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>{h}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              {otherCols.length > 0 && (
                <div className="mt-5">
                  <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Other columns</h4>
                  <p className="text-xs text-gray-500 dark:text-slate-400">Keep any extra column as a custom field on the lead.</p>
                  <div className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200 dark:divide-slate-800 dark:border-slate-700">
                    {otherCols.map((h) => (
                      <div key={h} className="flex items-center gap-3 px-3 py-2">
                        <input type="checkbox" checked={custom[h] !== undefined && custom[h] !== ''} onChange={(e) => setCustom((c) => ({ ...c, [h]: e.target.checked ? h : '' }))} className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500" aria-label={`Keep ${h}`} />
                        <span className="w-1/3 truncate text-sm text-gray-700 dark:text-slate-200">{h}</span>
                        {custom[h] ? (
                          <input value={custom[h]} onChange={(e) => setCustom((c) => ({ ...c, [h]: e.target.value }))} className={`${inputCls} py-1.5`} aria-label={`Field name for ${h}`} />
                        ) : (
                          <span className="text-xs text-gray-400">Not imported</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="mt-5">
                <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Preview</h4>
                <div className="mt-2 overflow-hidden rounded-xl border border-gray-200 dark:border-slate-700">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-gray-50 text-gray-500 dark:bg-slate-800 dark:text-slate-400">
                      <tr><th className="px-3 py-2 font-medium">Name</th><th className="px-3 py-2 font-medium">Phone</th><th className="hidden px-3 py-2 font-medium sm:table-cell">Interest</th><th className="hidden px-3 py-2 font-medium sm:table-cell">Location</th></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 text-gray-800 dark:divide-slate-800 dark:text-slate-200">
                      {preview.map((p, i) => (
                        <tr key={i}><td className="px-3 py-2">{p.name}</td><td className="px-3 py-2">{p.phone || <span className="text-rose-500">missing</span>}</td><td className="hidden px-3 py-2 sm:table-cell">{p.interest}</td><td className="hidden px-3 py-2 sm:table-cell">{p.place}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <label className="mt-5 block text-xs font-medium text-gray-600 dark:text-slate-300">
                Save this mapping for next time (optional)
                <input value={saveAs} onChange={(e) => setSaveAs(e.target.value)} maxLength={80} placeholder="e.g. Facebook leads export" className={`${inputCls} mt-1`} />
              </label>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Assign leads</h4>
                <div className="mt-2 grid gap-2 sm:grid-cols-3">
                  {[['none', "Don't assign"], ['single', 'One person'], ['round_robin', 'Split evenly']].map(([k, l]) => (
                    <button key={k} type="button" onClick={() => { setAssignMode(k); setAssignIds(k === 'none' ? [] : k === 'round_robin' ? team.map((a) => a.id) : team.slice(0, 1).map((a) => a.id)); }} className={`rounded-xl border px-3 py-2.5 text-sm font-semibold ${assignMode === k ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300' : 'border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'}`}>
                      {l}
                    </button>
                  ))}
                </div>
                {assignMode !== 'none' && (
                  <div className="mt-3 divide-y divide-gray-100 rounded-xl border border-gray-200 dark:divide-slate-800 dark:border-slate-700">
                    {team.map((a) => (
                      <label key={a.id} className="flex cursor-pointer items-center gap-3 px-3 py-2.5">
                        <input type={assignMode === 'single' ? 'radio' : 'checkbox'} name="assignee" checked={assignIds.includes(a.id)} onChange={() => (assignMode === 'single' ? setAssignIds([a.id]) : toggleAssignee(a.id))} className="h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500" />
                        <span className="flex-1 text-sm text-gray-800 dark:text-slate-200">{a.name}<span className="ml-2 text-xs text-gray-400">{a.role === 'owner' ? 'Owner' : 'Team member'}</span></span>
                      </label>
                    ))}
                    {team.length <= 1 && <p className="px-3 py-2.5 text-xs text-gray-500 dark:text-slate-400">Invite teammates from Team to split leads between people.</p>}
                  </div>
                )}
              </div>
              <div>
                <h4 className="text-sm font-semibold text-gray-900 dark:text-white">If a phone number already exists</h4>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {[['update', 'Update the existing lead'], ['skip', 'Skip it']].map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setDuplicates(k)} className={`rounded-xl border px-3 py-2.5 text-sm font-semibold ${duplicates === k ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300' : 'border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'}`}>
                      {l}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs text-gray-500 dark:text-slate-400">Duplicates are matched by phone number. Only US and Canada numbers are imported.</p>
              </div>
            </div>
          )}

          {step === 3 && result && (
            <div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[['New leads', result.created, 'text-emerald-600 dark:text-emerald-400'], ['Updated', result.updated, 'text-indigo-600 dark:text-indigo-300'], ['Duplicates', result.duplicatesInFile + result.skippedExisting, 'text-gray-700 dark:text-slate-200'], ['Invalid numbers', result.invalidCount, result.invalidCount ? 'text-amber-600 dark:text-amber-400' : 'text-gray-700 dark:text-slate-200']].map(([l, v, c]) => (
                  <div key={l} className="rounded-xl border border-gray-200 p-3 dark:border-slate-700">
                    <div className={`text-2xl font-bold ${c}`}>{Number(v || 0).toLocaleString()}</div>
                    <div className="text-xs text-gray-500 dark:text-slate-400">{l}</div>
                  </div>
                ))}
              </div>
              {result.invalid?.length > 0 && (
                <div className="mt-4">
                  <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Rows not imported</h4>
                  <ul className="mt-2 max-h-48 divide-y divide-gray-100 overflow-y-auto rounded-xl border border-gray-200 text-xs dark:divide-slate-800 dark:border-slate-700">
                    {result.invalid.map((r) => (
                      <li key={r.row} className="flex justify-between gap-3 px-3 py-2 text-gray-700 dark:text-slate-300"><span>Row {r.row}: {r.phone ? fmtPhone(r.phone) : '—'}</span><span className="text-gray-500">{r.reason}</span></li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          {error && <p className="mt-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{error}</p>}
        </div>

        <div className="grid auto-cols-fr grid-flow-col gap-2 border-t border-gray-100 px-5 py-4 sm:flex sm:justify-end dark:border-slate-800">
          {step === 1 && <button type="button" onClick={() => setStep(0)} disabled={busy} className={btnGhost}>Back</button>}
          {step === 2 && <button type="button" onClick={() => setStep(1)} disabled={busy} className={btnGhost}>Back</button>}
          {step < 3 && <button type="button" onClick={onClose} disabled={busy} className={btnGhost}>Cancel</button>}
          {step === 1 && <button type="button" onClick={() => setStep(2)} disabled={!fields.phone} className={btnPrimary}>Next</button>}
          {step === 2 && (
            <button type="button" onClick={doImport} disabled={busy || (assignMode !== 'none' && assignIds.length === 0)} className={btnPrimary}>
              {busy ? 'Importing…' : `Import ${(parsed?.totalRows || 0).toLocaleString()} rows`}
            </button>
          )}
          {step === 3 && <button type="button" onClick={onClose} className={btnPrimary}>View leads</button>}
        </div>
      </div>
    </div>
  );
}

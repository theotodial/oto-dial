import { useEffect, useRef, useState } from 'react';
import { CheckIcon, HeadsetIcon, MicIcon } from './icons';

/**
 * Popover to pick the speaker (setSinkId) and microphone for the live call.
 * Only rendered when the engine exposes listAudioDevices (FreeSWITCH engine).
 */
export default function AudioDeviceMenu({ open, onClose, listAudioDevices, outputId, inputId, onPickOutput, onPickInput }) {
  const [devices, setDevices] = useState({ inputs: [], outputs: [] });
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    listAudioDevices?.().then((d) => alive && setDevices(d || { inputs: [], outputs: [] }));
    const onDoc = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose?.();
    };
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    const t = setTimeout(() => {
      document.addEventListener('pointerdown', onDoc, true);
      document.addEventListener('keydown', onKey);
    }, 0);
    return () => {
      alive = false;
      clearTimeout(t);
      document.removeEventListener('pointerdown', onDoc, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, listAudioDevices, onClose]);

  if (!open) return null;

  const Section = ({ title, icon, items, selected, onPick }) =>
    items.length > 0 && (
      <div className="py-1.5">
        <div className="px-3 pb-1 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-white/50">
          {icon}
          {title}
        </div>
        {items.map((d) => {
          const active = (selected || '') === (d.id || '');
          return (
            <button
              key={`${title}-${d.id || 'default'}`}
              type="button"
              onClick={() => onPick(d.id)}
              className={`w-full flex items-center gap-2 px-3 py-2 text-left text-sm rounded-lg transition-colors ${
                active ? 'text-white bg-white/10' : 'text-white/80 hover:bg-white/10'
              }`}
            >
              <span className="flex-1 truncate">{d.label}</span>
              {active && <CheckIcon className="w-4 h-4 text-emerald-400 flex-shrink-0" />}
            </button>
          );
        })}
      </div>
    );

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Audio devices"
      className="absolute bottom-full mb-3 left-1/2 -translate-x-1/2 z-30 w-72 max-h-80 overflow-y-auto rounded-2xl bg-slate-800/95 backdrop-blur-xl border border-white/10 shadow-2xl p-1.5"
    >
      <Section title="Speaker" icon={<HeadsetIcon className="w-3.5 h-3.5" />} items={devices.outputs} selected={outputId} onPick={onPickOutput} />
      <Section title="Microphone" icon={<MicIcon className="w-3.5 h-3.5" />} items={devices.inputs} selected={inputId} onPick={onPickInput} />
      {devices.inputs.length === 0 && devices.outputs.length === 0 && (
        <p className="px-3 py-3 text-sm text-white/60">No audio devices found.</p>
      )}
    </div>
  );
}

import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { List, Plus, Trash2, Play, Settings, User } from 'lucide-react';
import {
  listAgents,
  createAgent,
  updateAgent,
  deleteAgent,
  getVoices,
} from '../api';

const LANGUAGES = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'es-ES', label: 'Spanish (ES)' },
  { code: 'fr-FR', label: 'French (FR)' },
  { code: 'de-DE', label: 'German (DE)' },
];

const VARIABLES = ['{{first_name}}', '{{company}}', '{{date_time}}', '{{timezone}}'];

const initialForm = () => ({
  name: '',
  language: 'en-US',
  firstMessage: '',
  voiceId: '',
  systemPrompt: '',
  endpointingThreshold: 500,
  bargeIn: true,
  maxCallDuration: 5,
  amd: false,
  backgroundNoise: false,
});

export default function AgentsPage() {
  const navigate = useNavigate();
  const [agents, setAgents] = useState([]);
  const [voices, setVoices] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [form, setForm] = useState(initialForm());

  useEffect(() => {
    loadAgents();
    loadVoices();
  }, []);

  const loadAgents = async () => {
    try {
      setLoading(true);
      const res = await listAgents();
      setAgents(Array.isArray(res) ? res : []);
    } catch {
      setError('Failed to load agents');
    } finally {
      setLoading(false);
    }
  };

  const loadVoices = async () => {
    try {
      const res = await getVoices();
      setVoices(Array.isArray(res) ? res : []);
    } catch {
      setError('Failed to load voices');
    }
  };

  const selectAgent = (agent) => {
    setSelectedId(agent.id);
    setForm({
      name: agent.name ?? '',
      language: agent.language ?? 'en-US',
      firstMessage: agent.firstMessage ?? '',
      voiceId: agent.voiceId ?? '',
      systemPrompt: agent.systemPrompt ?? '',
      endpointingThreshold: agent.endpointingThreshold ?? 500,
      bargeIn: agent.bargeIn ?? true,
      maxCallDuration: agent.maxCallDuration ?? 5,
      amd: agent.amd ?? false,
      backgroundNoise: agent.backgroundNoise ?? false,
    });
  };

  const newAgent = () => {
    setSelectedId(null);
    setForm(initialForm());
  };

  const handleChange = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const insertVariable = (variable) => {
    setForm((prev) => ({
      ...prev,
      systemPrompt: prev.systemPrompt ? `${prev.systemPrompt} ${variable}` : variable,
    }));
  };

  const saveAgent = async (e) => {
    e.preventDefault();
    try {
      setLoading(true);
      if (selectedId) {
        await updateAgent(selectedId, form);
      } else {
        await createAgent(form);
      }
      setError(null);
      await loadAgents();
    } catch {
      setError('Failed to save agent');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this agent?')) return;
    try {
      await deleteAgent(id);
      await loadAgents();
      if (selectedId === id) newAgent();
    } catch {
      setError('Failed to delete agent');
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-8">
      <div className="max-w-7xl mx-auto">
        <div className="flex flex-col md:flex-row gap-6">
          {/* Left: Agent List */}
          <div className="flex-1 bg-white rounded-xl shadow border border-gray-200 p-6">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-lg font-semibold text-gray-800 flex items-center gap-2">
                <List size={20} /> Agents
              </h2>
              <button
                onClick={newAgent}
                className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition"
              >
                <Plus size={16} /> Create New
              </button>
            </div>

            {error && (
              <div className="mb-4 p-3 rounded bg-red-50 text-red-700 text-sm">
                {error}
              </div>
            )}

            <div className="space-y-2">
              {(Array.isArray(agents) ? agents : []).map((agent) => (
                <button
                  key={agent.id}
                  onClick={() => selectAgent(agent)}
                  className={`w-full flex items-center justify-between px-4 py-3 rounded-lg border transition text-left ${
                    selectedId === agent.id
                      ? 'bg-blue-50 border-blue-200 text-blue-900'
                      : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <User className="w-5 h-5 text-gray-400" />
                    <div>
                      <div className="font-medium">{agent.name}</div>
                      <div className="text-xs text-gray-500">{agent.language}</div>
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(agent.id);
                    }}
                    className="p-1 text-gray-400 hover:text-red-600"
                  >
                    <Trash2 size={16} />
                  </button>
                </button>
              ))}
              {agents.length === 0 && (
                <div className="text-center py-8 text-gray-500 text-sm">
                  No agents found. Click "Create New" to add one.
                </div>
              )}
            </div>
          </div>

          {/* Right: Agent Editor */}
          <div className="md:flex-1 bg-white rounded-xl shadow border border-gray-200 p-6">
            {selectedId ? (
              <>
                <div className="flex justify-between items-center mb-6">
                  <h2 className="text-lg font-semibold text-gray-800">Agent Editor</h2>
                  <button
                    onClick={() => navigate('/otovoice/test-lab')}
                    className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition"
                  >
                    <Play size={16} /> Test in Lab
                  </button>
                </div>

                <form onSubmit={saveAgent} className="space-y-6">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-gray-700">Name</label>
                      <input
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        value={form.name}
                        onChange={(e) => handleChange('name', e.target.value)}
                        placeholder="Agent name"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-gray-700">Language</label>
                      <select
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        value={form.language}
                        onChange={(e) => handleChange('language', e.target.value)}
                      >
                        {LANGUAGES.map((lang) => (
                          <option key={lang.code} value={lang.code}>
                            {lang.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-gray-700">First Message</label>
                      <input
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        value={form.firstMessage}
                        onChange={(e) => handleChange('firstMessage', e.target.value)}
                        placeholder="Hello, how can I help you?"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-gray-700">Voice</label>
                      <select
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        value={form.voiceId}
                        onChange={(e) => handleChange('voiceId', e.target.value)}
                      >
                        <option value="">Select voice</option>
                        {(Array.isArray(voices) ? voices : []).map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name || v.id}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700">System Prompt</label>
                    <div className="relative">
                      <textarea
                        className="w-full h-48 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono text-sm"
                        value={form.systemPrompt}
                        onChange={(e) => handleChange('systemPrompt', e.target.value)}
                        placeholder="You are a helpful voice assistant..."
                      />
                      <div className="absolute right-3 top-3 flex gap-1">
                        {VARIABLES.map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => insertVariable(v)}
                            className="text-xs px-2 py-1 bg-blue-50 border border-blue-200 rounded text-blue-700 hover:bg-blue-100 transition"
                            title={`Insert ${v}`}
                          >
                            {v}
                          </button>
                        ))}
                      </div>
                    </div>
                    <p className="text-xs text-gray-500">
                      Click variable chips to insert into the prompt.
                    </p>
                  </div>

                  <div className="border-t pt-6">
                    <h3 className="text-sm font-semibold text-gray-800 mb-4 flex items-center gap-2">
                      <Settings size={16} className="text-gray-600" />
                      Turn-Taking & Realism
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700 flex justify-between">
                          Silence/Endpointing Threshold
                          <span className="text-xs text-gray-500">
                            {form.endpointingThreshold} ms
                          </span>
                        </label>
                        <input
                          type="range"
                          min="200"
                          max="1500"
                          value={form.endpointingThreshold}
                          onChange={(e) =>
                            handleChange('endpointingThreshold', Number(e.target.value))
                          }
                          className="w-full accent-blue-600"
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={form.bargeIn}
                            onChange={(e) => handleChange('bargeIn', e.target.checked)}
                            className="rounded text-blue-600 focus:ring-blue-500"
                          />
                          Barge-in (allow interruption)
                        </label>
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700 flex justify-between">
                          Max Call Duration
                          <span className="text-xs text-gray-500">
                            {form.maxCallDuration} min
                          </span>
                        </label>
                        <input
                          type="range"
                          min="1"
                          max="30"
                          value={form.maxCallDuration}
                          onChange={(e) =>
                            handleChange('maxCallDuration', Number(e.target.value))
                          }
                          className="w-full accent-blue-600"
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={form.amd}
                            onChange={(e) => handleChange('amd', e.target.checked)}
                            className="rounded text-blue-600 focus:ring-blue-500"
                          />
                          AMD (Voicemail Detection)
                        </label>
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={form.backgroundNoise}
                            onChange={(e) =>
                              handleChange('backgroundNoise', e.target.checked)
                            }
                            className="rounded text-blue-600 focus:ring-blue-500"
                          />
                          Background Comfort Noise
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 flex justify-end gap-3">
                    <button
                      type="button"
                      onClick={newAgent}
                      className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition"
                    >
                      Reset
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="px-6 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition"
                    >
                      {loading ? 'Saving...' : 'Save Agent'}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center h-64 text-gray-500">
                <List size={32} className="mb-2 opacity-50" />
                <p className="text-sm">
                  Select an agent to edit, or create a new one.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

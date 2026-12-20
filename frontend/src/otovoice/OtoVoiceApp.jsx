import { Routes, Route, Navigate } from "react-router-dom";
import OtoVoiceLayout from "./OtoVoiceLayout";
import OverviewPage from "./pages/OverviewPage";
import AgentsPage from "./pages/AgentsPage";

const PlaceholderPage = ({ title }) => (
  <div className="p-6 text-slate-400">
    <h2 className="text-lg font-semibold">{title}</h2>
    <p className="mt-2 text-sm">Phase 1 placeholder — coming soon.</p>
  </div>
);

const TestLabPage = () => <PlaceholderPage title="Test Lab" />;
const ConnectorsPage = () => <PlaceholderPage title="Connectors & AI" />;
const CallLogsPage = () => <PlaceholderPage title="Call Logs" />;
const BillingPage = () => <PlaceholderPage title="Billing & Credits" />;

export default function OtoVoiceApp() {
  return (
    <OtoVoiceLayout>
      <Routes>
        <Route index element={<OverviewPage />} />
        <Route path="agents" element={<AgentsPage />} />
        <Route path="test-lab" element={<TestLabPage />} />
        <Route path="connectors" element={<ConnectorsPage />} />
        <Route path="calls" element={<CallLogsPage />} />
        <Route path="billing" element={<BillingPage />} />
        <Route path="*" element={<Navigate to="/otovoice" replace />} />
      </Routes>
    </OtoVoiceLayout>
  );
}


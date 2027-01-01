import { Routes, Route, Navigate } from "react-router-dom";
import OtoVoiceLayout from "./OtoVoiceLayout";
import OverviewPage from "./pages/OverviewPage";
import AgentsPage from "./pages/AgentsPage";
import KnowledgeBasePage from "./pages/KnowledgeBasePage";
import CampaignsPage from "./pages/CampaignsPage";
import TestLabPage from "./pages/TestLabPage";
import ConnectorsPage from "./pages/ConnectorsPage";
import CallLogsPage from "./pages/CallLogsPage";
import BillingPage from "./pages/BillingPage";
import AnalyticsPage from "./pages/AnalyticsPage";
import DevelopersPage from "./pages/DevelopersPage";
import FollowupsPage from "./pages/FollowupsPage";
import RecentsPage from "./pages/RecentsPage";

export default function OtoVoiceApp() {
  return (
    <OtoVoiceLayout>
      <Routes>
        <Route index element={<OverviewPage />} />
        <Route path="agents" element={<AgentsPage />} />
        <Route path="knowledge" element={<KnowledgeBasePage />} />
          <Route path="campaigns" element={<CampaignsPage />} />
        <Route path="test-lab" element={<TestLabPage />} />
        <Route path="connectors" element={<ConnectorsPage />} />
        <Route path="calls" element={<CallLogsPage />} />
        <Route path="followups" element={<FollowupsPage />} />
        <Route path="recents" element={<RecentsPage />} />
        <Route path="billing" element={<BillingPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="developers" element={<DevelopersPage />} />
        <Route path="*" element={<Navigate to="/otovoice" replace />} />
      </Routes>
    </OtoVoiceLayout>
  );
}

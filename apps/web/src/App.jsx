import { Suspense, lazy, useEffect } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { bootstrapAuth, useAuth } from '@/store/auth.js';
import { ErrorBoundary } from '@/components/common/ErrorBoundary.jsx';
import { FullPageLoader, PageLoader } from '@/components/ui/spinner.jsx';

const AppShell = lazy(() => import('@/components/layout/AppShell.jsx'));
const AuthLayout = lazy(() => import('@/pages/auth/AuthLayout.jsx'));

const LoginPage = lazy(() => import('@/pages/auth/LoginPage.jsx'));
const RegisterPage = lazy(() => import('@/pages/auth/RegisterPage.jsx'));
const ForgotPasswordPage = lazy(() => import('@/pages/auth/ForgotPasswordPage.jsx'));
const ResetPasswordPage = lazy(() => import('@/pages/auth/ResetPasswordPage.jsx'));
const VerifyEmailPage = lazy(() => import('@/pages/auth/VerifyEmailPage.jsx'));

const DashboardPage = lazy(() => import('@/pages/DashboardPage.jsx'));
const MailboxPage = lazy(() => import('@/pages/MailboxPage.jsx'));
const SchedulerPage = lazy(() => import('@/pages/SchedulerPage.jsx'));
const ContactsPage = lazy(() => import('@/pages/ContactsPage.jsx'));
const GroupsPage = lazy(() => import('@/pages/GroupsPage.jsx'));
const TemplatesPage = lazy(() => import('@/pages/TemplatesPage.jsx'));
const CampaignsPage = lazy(() => import('@/pages/CampaignsPage.jsx'));
const CampaignDetailPage = lazy(() => import('@/pages/CampaignDetailPage.jsx'));
const FollowupsPage = lazy(() => import('@/pages/FollowupsPage.jsx'));
const FollowupDetailPage = lazy(() => import('@/pages/FollowupDetailPage.jsx'));
const AiStudioPage = lazy(() => import('@/pages/AiStudioPage.jsx'));
const WorkflowsPage = lazy(() => import('@/pages/WorkflowsPage.jsx'));
const WorkflowBuilderPage = lazy(() => import('@/pages/WorkflowBuilderPage.jsx'));
const AgentsPage = lazy(() => import('@/pages/AgentsPage.jsx'));
const ApprovalsPage = lazy(() => import('@/pages/ApprovalsPage.jsx'));
const AlertsPage = lazy(() => import('@/pages/AlertsPage.jsx'));
const EmailLogPage = lazy(() => import('@/pages/EmailLogPage.jsx'));
const FaqPage = lazy(() => import('@/pages/FaqPage.jsx'));
const AnalyticsPage = lazy(() => import('@/pages/AnalyticsPage.jsx'));
const ActivityPage = lazy(() => import('@/pages/ActivityPage.jsx'));

const SettingsLayout = lazy(() => import('@/pages/settings/SettingsLayout.jsx'));
const ProfileSettingsPage = lazy(() => import('@/pages/settings/ProfileSettingsPage.jsx'));
const AccountsSettingsPage = lazy(() => import('@/pages/settings/AccountsSettingsPage.jsx'));
const SecuritySettingsPage = lazy(() => import('@/pages/settings/SecuritySettingsPage.jsx'));
const NotificationsSettingsPage = lazy(() => import('@/pages/settings/NotificationsSettingsPage.jsx'));
const DataPrivacySettingsPage = lazy(() => import('@/pages/settings/DataPrivacySettingsPage.jsx'));
const AdminPage = lazy(() => import('@/pages/AdminPage.jsx'));
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage.jsx'));

function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') {
    return (
      <div className="bg-auth-gradient flex min-h-screen items-center justify-center">
        <FullPageLoader label="Restoring your workspace…" />
      </div>
    );
  }
  if (status !== 'authenticated') {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <Outlet />;
}

function GuestOnly() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') {
    return (
      <div className="bg-auth-gradient flex min-h-screen items-center justify-center">
        <FullPageLoader label="Checking your session…" />
      </div>
    );
  }
  if (status === 'authenticated') {
    const from = location.state?.from;
    return <Navigate to={from && from.startsWith('/') ? from : '/dashboard'} replace />;
  }
  return <Outlet />;
}

function RequireAdmin() {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <Navigate to="/dashboard" replace />;
  return <Outlet />;
}

export default function App() {
  useEffect(() => {
    bootstrapAuth();
  }, []);

  return (
    <ErrorBoundary>
      <Suspense fallback={<FullPageLoader label="Loading AutoMail…" />}>
        <Routes>
          {/* Public auth pages */}
          <Route element={<AuthLayout />}>
            <Route element={<GuestOnly />}>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
            </Route>
            <Route path="/verify-email" element={<VerifyEmailPage />} />
          </Route>

          {/* Protected workspace */}
          <Route element={<RequireAuth />}>
            <Route element={<AppShell />}>
              <Route path="/" element={<Navigate to="/dashboard" replace />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/mail/:folder" element={<MailboxPage />} />
              <Route path="/scheduler" element={<SchedulerPage />} />

              <Route path="/contacts" element={<ContactsPage />} />
              <Route path="/groups" element={<GroupsPage />} />
              <Route path="/templates" element={<TemplatesPage />} />
              <Route path="/campaigns" element={<CampaignsPage />} />
              <Route path="/campaigns/:id" element={<CampaignDetailPage />} />
              <Route path="/followups" element={<FollowupsPage />} />
              <Route path="/followups/:id" element={<FollowupDetailPage />} />

              <Route path="/ai-studio" element={<AiStudioPage />} />
              <Route path="/workflows" element={<WorkflowsPage />} />
              <Route path="/workflows/new" element={<WorkflowBuilderPage />} />
              <Route path="/workflows/:id" element={<WorkflowBuilderPage />} />
              <Route path="/agents" element={<AgentsPage />} />

              <Route path="/approvals" element={<ApprovalsPage />} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="/email-log" element={<EmailLogPage />} />
              <Route path="/faq" element={<FaqPage />} />

              <Route path="/analytics" element={<AnalyticsPage />} />
              <Route path="/activity" element={<ActivityPage />} />

              <Route path="/settings" element={<SettingsLayout />}>
                <Route index element={<Navigate to="/settings/profile" replace />} />
                <Route path="profile" element={<ProfileSettingsPage />} />
                <Route path="accounts" element={<AccountsSettingsPage />} />
                <Route path="security" element={<SecuritySettingsPage />} />
                <Route path="notifications" element={<NotificationsSettingsPage />} />
                <Route path="data" element={<DataPrivacySettingsPage />} />
              </Route>

              <Route element={<RequireAdmin />}>
                <Route path="/admin" element={<AdminPage />} />
              </Route>

              <Route
                path="*"
                element={
                  <Suspense fallback={<PageLoader />}>
                    <NotFoundPage />
                  </Suspense>
                }
              />
            </Route>
          </Route>
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}

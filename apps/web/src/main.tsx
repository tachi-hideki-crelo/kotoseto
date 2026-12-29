import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { ThemeProvider } from "next-themes";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import App from "./App";
import AccountDeletionInfo from "./components/AccountDeletionInfo";
import { HelpPage } from "./components/HelpPage";
import {
  CommerceDisclosure,
  PrivacyPolicy,
  SupportPage,
  TermsOfUse,
} from "./components/LegalPages";
import PlusPage from "./components/PlusPage";
import UpdateNotice from "./components/UpdateNotice";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: { mutations: { retry: false } },
});
const rootRoute = createRootRoute({ component: () => <Outlet /> });
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: App,
});
const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset-password",
  component: App,
});
const accountDeletionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/account-deletion",
  component: AccountDeletionInfo,
});
const privacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/privacy",
  component: PrivacyPolicy,
});
const termsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/terms",
  component: TermsOfUse,
});
const commerceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/legal/commerce",
  component: CommerceDisclosure,
});
const helpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help",
  component: HelpPage,
});
const supportRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/support",
  component: SupportPage,
});
const plusRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/plus",
  component: PlusPage,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([
    indexRoute,
    resetPasswordRoute,
    accountDeletionRoute,
    privacyRoute,
    termsRoute,
    commerceRoute,
    helpRoute,
    supportRoute,
    plusRoute,
  ]),
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("Root element missing");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <RouterProvider router={router} />
      <UpdateNotice />
      <Toaster position="bottom-right" richColors closeButton />
    </ThemeProvider>
  </QueryClientProvider>,
);

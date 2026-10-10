import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppUpdateNotice } from "../components/AppUpdateNotice";
import { AppThemeProvider } from "../lib/theme";
import { WorkspaceProvider } from "../lib/workspace";

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AppThemeProvider>
        <WorkspaceProvider>
          <StatusBar style="auto" />
          <AppUpdateNotice />
          <Stack screenOptions={{ headerShown: false }} />
        </WorkspaceProvider>
      </AppThemeProvider>
    </SafeAreaProvider>
  );
}

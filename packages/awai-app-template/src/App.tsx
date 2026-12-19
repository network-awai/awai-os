import type { Client } from "@osdk/client";
import { OsdkProvider } from "@osdk/react";
import { OsdkThemeProvider } from "@osdk/react-components/experimental/theme";
import { SampleScreen } from "./SampleScreen.js";

export interface AppProps {
  client: Client;
}

export function App({ client }: AppProps) {
  return (
    <OsdkThemeProvider defaultTheme="system">
      <OsdkProvider client={client}>
        <SampleScreen />
      </OsdkProvider>
    </OsdkThemeProvider>
  );
}

import "@osdk/react-components/styles.css";
import "@awai/ui/style.css";
import "./style.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { createTemplateClient } from "./client.js";

const client = createTemplateClient();
const root = document.getElementById("root");
if (!root) throw new Error("Missing #root mount point");

createRoot(root).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);

import { createRoot } from "react-dom/client";
import { QaFixture } from "./fixture";
import { makeFixtureClient } from "./fixture-client";
import { startNativeProbe } from "./native-probe";
import "./fixture.css";

startNativeProbe();
createRoot(document.getElementById("root")!).render(<QaFixture client={makeFixtureClient()} />);

import { SampleScreen, type ScreenState } from "./SampleScreen.js";

const meta = {
  title: "Template/SampleScreen",
  component: SampleScreen,
  args: { forcedState: "empty" },
};

export default meta;

const states: ScreenState[] = ["loading", "empty", "denied", "error", "stale", "unknown"];
export const AllStates = {
  render: () => (
    <div>
      {states.map((state) => (
        <div key={state} data-state={state}>
          <SampleScreen forcedState={state} />
        </div>
      ))}
    </div>
  ),
};

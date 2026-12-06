// contracts §5.4: summarize (metric in MT3; log/trace/profile arrive with LG2/TR2/PR2).
import { MiravizError, type SummarizeFn } from "@miraviz/core";
import { fit } from "./caps.js";
import { logBuilder } from "./log.js";
import { metricBuilder } from "./metric.js";
import { profileBuilder } from "./profile.js";

export const summarize: SummarizeFn = (d, source) => {
  switch (d.kind) {
    case "metric":
      return fit(metricBuilder(d, source));
    case "log":
      return fit(logBuilder(d, source));
    case "profile":
      return fit(profileBuilder(d, source));
    default:
      // TR2 (trace) replaces this branch.
      throw new MiravizError("E_INTERNAL", "not implemented");
  }
};

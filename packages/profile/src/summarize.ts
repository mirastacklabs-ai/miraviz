// contracts §5.4: summarize (metric in MT3; log/trace/profile arrive with LG2/TR2/PR2).
import { MiravizError, type SummarizeFn } from "@miraviz/core";
import { fit } from "./caps.js";
import { logBuilder } from "./log.js";
import { metricBuilder } from "./metric.js";
import { profileBuilder } from "./profile.js";
import { traceBuilder } from "./trace.js";

export const summarize: SummarizeFn = (d, source) => {
  switch (d.kind) {
    case "metric":
      return fit(metricBuilder(d, source));
    case "log":
      return fit(logBuilder(d, source));
    case "profile":
      return fit(profileBuilder(d, source));
    case "trace":
      return fit(traceBuilder(d, source));
    default:
      // Every kind has a builder; this guards against an unknown kind.
      throw new MiravizError("E_INTERNAL", "not implemented");
  }
};

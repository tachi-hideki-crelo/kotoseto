// Saving a draft without losing input lives in shared, so the web and the
// phone follow the same steps.
export {
  type DraftSaveInput,
  type DraftSaveMemory,
  saveDraftKeepingInput,
} from "@taskroom/shared";

import { useEffect, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { Button } from "./common";

/** Opens the page to change or cancel what was bought on the Web. */
export default function ManageButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The Back button may show this page again just as it was left.
  useEffect(() => {
    const shown = () => setBusy(false);
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);
  async function open() {
    setBusy(true);
    setError("");
    try {
      location.assign((await api.plan.manage()).url);
    } catch (error) {
      setError(errorMessage(error));
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant="outline"
        className="justify-self-start"
        disabled={busy}
        onClick={() => void open()}
      >
        お支払いと解約
      </Button>
      {error && (
        <p className="form-error basis-full" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

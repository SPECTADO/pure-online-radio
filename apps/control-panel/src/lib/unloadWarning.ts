/** Makes the browser ask before this tab is reloaded or closed. Returns the function that stops it. */
export function warnBeforeUnload(target: Pick<Window, "addEventListener" | "removeEventListener"> = window): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    // Older browsers ask only when this is set.
    event.returnValue = "";
  };
  target.addEventListener("beforeunload", onBeforeUnload);
  return () => target.removeEventListener("beforeunload", onBeforeUnload);
}

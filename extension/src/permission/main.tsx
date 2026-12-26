import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anek-devanagari';
import '../sidepanel/styles.css';
import { installLocal, localAvailability } from '../sidepanel/recognition';

/** Side panels cannot reliably show Chrome's microphone prompt, so it happens here. */
function Permission() {
  const [state, setState] = useState<'ask' | 'granted' | 'denied'>('ask');
  const request = async () => {
    // Started here because Chrome may want a click before it downloads its speech pack. The panel waits for the same download.
    void localAvailability().then((a) => { if (a === 'downloadable') void installLocal(); });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setState('granted');
    } catch { setState('denied'); }
  };
  return (
    <main className="permission">
      <div className="plate"><p className="plate-goal">Let Karta hear you</p><p lang="hi">कर्ता को माइक इस्तेमाल करने दें</p></div>
      {state === 'granted'
        ? <p role="status">The microphone is ready. Close this tab, then say “Hey Karta” with the Karta panel open.</p>
        : <>
            <p>While the Karta panel is open, the microphone stays on so Karta can hear “Hey Karta”. Closing the panel turns it off.</p>
            <p>Chrome listens for “Hey Karta” on this computer, after downloading about 60 MB once. If your Chrome cannot do that, Google listens instead, and everything the microphone hears goes to Google while the panel is open. You can turn this off under My details.</p>
            {state === 'denied' && <p role="alert" className="error-text">Chrome blocked the microphone. Select the icon at the left of the address bar, allow the microphone, then try again.</p>}
            <button className="btn primary" onClick={request}>Allow microphone</button>
          </>}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Permission />);

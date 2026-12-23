import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anek-devanagari';
import '../sidepanel/styles.css';

/** Side panels cannot reliably show Chrome's microphone prompt, so it happens here. */
function Permission() {
  const [state, setState] = useState<'ask' | 'granted' | 'denied'>('ask');
  const request = async () => {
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
        ? <p role="status">The microphone is ready. Close this tab, then press the mic in the Karta panel.</p>
        : <>
            <p>Karta listens only after you press the mic button or its shortcut, and stops when you press it again.</p>
            {state === 'denied' && <p role="alert" className="error-text">Chrome blocked the microphone. Select the icon at the left of the address bar, allow the microphone, then try again.</p>}
            <button className="btn primary" onClick={request}>Allow microphone</button>
          </>}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Permission />);

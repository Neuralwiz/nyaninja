// WebRTC foundation – voice + data channel ready
export async function startVoiceSession({ onTranscript, onAgentAudio }) {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach(t => pc.addTrack(t, stream));
  const dc = pc.createDataChannel("chat");
  dc.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.transcript) onTranscript?.(msg.transcript);
      if (msg.audio) onAgentAudio?.(msg.audio);
    } catch {}
  };
  console.log("WebRTC peer ready", pc);
  return { pc, dc, stop: () => { stream.getTracks().forEach(t => t.stop()); pc.close(); } };
}
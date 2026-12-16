# Optional Linux fixture for the manual voice probe. Only synthetic digits are spoken.
import ctypes as c
import io
import sys
import tempfile
import wave

flite = c.CDLL("libflite.so.1", mode=c.RTLD_GLOBAL)
slt = c.CDLL("libflite_cmu_us_slt.so.1")
flite.flite_init()
slt.register_cmu_us_slt.restype = c.c_void_p
voice = slt.register_cmu_us_slt(None)
flite.flite_text_to_speech.argtypes = [c.c_char_p, c.c_void_p, c.c_char_p]
flite.flite_text_to_speech.restype = c.c_float
words = "zero one two three four five six seven eight nine".split()
message = ", ".join(words[int(n)] for n in sys.argv[1])
with tempfile.NamedTemporaryFile(suffix=".wav") as out:
    if flite.flite_text_to_speech(message.encode(), voice, out.name.encode()) <= 0:
        raise RuntimeError("Speech synthesis failed")
    with wave.open(out.name, "rb") as audio:
        if (audio.getnchannels(), audio.getframerate(), audio.getsampwidth()) != (1, 16000, 2):
            raise RuntimeError("Unexpected fixture format")
        raw = audio.readframes(audio.getnframes())

data = io.BytesIO()
with wave.open(data, "wb") as result:
    result.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
    result.writeframes(raw)
sys.stdout.buffer.write(data.getvalue())

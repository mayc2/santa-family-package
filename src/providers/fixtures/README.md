# Deterministic provider fixtures

These adapters are in-memory development fixtures. They do not contact a provider, persist a financial ledger, or establish provider quality, retention, quotas, or production cost.

The MP3 fixture is an original quiet 440 Hz tone generated for structural playback tests. It contains no speech and is always labeled `synthetic-fixture`. It must be rejected by production publication unless an explicit synthetic test mode is in use.

- Format: mono MPEG Layer III, 16 kHz, 16 kbit/s
- Decoded duration inspected with ffprobe: 60.084 seconds
- Size: 120,168 bytes
- SHA-256: `bde3443e4bc67ea4ded15f9b83b26190ed461a6db7d61cf79b53efd44a4e2425`

Generation command:

```sh
ffmpeg -f lavfi -i sine=frequency=440:sample_rate=16000:duration=60 -af volume=0.01 -ac 1 -b:a 16k -map_metadata -1 -fflags +bitexact -flags:a +bitexact -write_xing 0 -id3v2_version 0 synthetic-tone.mp3
```

The checked-in module stores the exact bytes as base64 to keep the runtime fixture independent of filesystem/network access. Re-encoding with a different encoder version can change the byte hash; the recorded file is the fixture authority.

Fixture costs are deliberately synthetic integer micro-dollar values. They test accounting, replay, and uncertain-outcome behavior and must never be used as a provider price quote.

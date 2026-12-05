# Minimize meeting data during calls and rooms

Each meeting uses one selected model provider per session. The organizer can approve a retry with a different provider. Provider selection happens before capture starts so participants can understand where their meeting data will go.

On-device macOS capture (`ScreenCaptureKit` and `AVFoundation`) and self-hosted WebRTC rooms process audio with no permanent recording-media retention on external servers. The app sends the selected model only transcript excerpts and deduplicated screen-share frames needed for the plan. The organizer can choose transcript-only mode. Capture starts only after participants consent and pauses before late arrivals are admitted until they consent.

The app keeps evidence for seven days and the private action plan for 30 days, with earlier deletion available. The plan keeps timestamps and marks expired evidence. A live capture interruption may create an evidence gap, which the plan reports. This trades recording recovery for a smaller amount of retained meeting data.

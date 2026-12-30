#!/bin/sh
# Bridge-MT V1.1 on the factory 6.1.111-rt42 kernel. No capture devices.
set -eu
export PATH=/sbin:/bin:/usr/sbin:/usr/bin LC_ALL=C HOME=/
ready=/run/bridge-speaker
control=/dev/snd/controlC0
playback=/dev/snd/pcmC0D0p
tone=/usr/lib/bridge/test.wav

check_mixer() {
    result=$(amixer -c 0 cget "name=$1")
    printf '%s\n' "$result" | grep -qE "^[[:space:]]*: values=$2$"
}

case "${1:-}" in
    init)
        test "$(id -u)" = 0
        rm -f "$ready"
        test -c "$control" && test -c "$playback" || exit 1
        test -r "$tone"
        # Stock S25audio_setup.sh selects the right channel. On PCUPID the
        # DAC scale is 0.125 dB per step, with 511 at unity. Never boost it.
        amixer -c 0 cget 'name=DAC Playback Volume' | grep -q 'values=2,min=0,max=1023,'
        amixer -q -c 0 cset name=CHANNEL_MODE_PLAYBACK ONLY_RIGHT
        amixer -q -c 0 cset name=DAC_SEL DMA
        amixer -q -c 0 cset 'name=DAC Playback Volume' 463,463
        amixer -q -c 0 cset 'name=DAC Mute' off
        check_mixer CHANNEL_MODE_PLAYBACK 6
        check_mixer DAC_SEL 1
        check_mixer 'DAC Playback Volume' 463,463
        check_mixer 'DAC Mute' off
        # alsa-lib's hw plugin opens the associated control node read/write.
        chown root:nobody "$control" "$playback"
        chmod 660 "$control" "$playback"
        touch "$ready"
        ;;
    play|new|pending|claimed|holding|release|cancelled|resetting|failed|address)
        test -f "$ready"
        # Zero is silent and never starts playback. Attenuate by 6 dB (48
        # mixer steps) per 25 percentage points below the tested ceiling.
        case "${2:-}" in
            [1-9]|[1-9][0-9]|100) level=$((463 - ((100 - $2) * 48 + 12) / 25)) ;;
            *) exit 2 ;;
        esac
        amixer -q -c 0 cset 'name=DAC Playback Volume' "$level,$level"
        check_mixer 'DAC Playback Volume' "$level,$level"
        # The panel streams the complete IP announcement with a 15 s deadline.
        if [ "$1" = address ]; then
            exec aplay -q -D hw:0,0 -t raw -f S16_LE -r 48000 -c 2
        fi
        # The 200 ms beep and local speech share the same playback format.
        # Only the fixed tokens above can select a packaged prompt.
        if [ "$1" != play ]; then tone=/usr/lib/bridge/voice/$1.wav; fi
        exec timeout 6 aplay -q -D hw:0,0 "$tone"
        ;;
    *) exit 2 ;;
esac

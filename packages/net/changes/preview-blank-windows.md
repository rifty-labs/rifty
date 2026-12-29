- **Fixed:** a window or frame a preview page makes blank, writes into (`document.write('Please wait')`) and then sends on,
  by `location`, `src` or a script's timer in it, shows the program's page, not the host's.
- **Fixed:** after a preview page's blank window went to `mailto:`, the host's next new window showed the program's page for
  as long as that window was open; now for ten seconds at most.
- **Fixed:** a blank window or hidden frame a preview page sends on by `open(url, name)` or a `target` no longer leaves the
  host's next window or frame to the program while the answer is awaited, or after a file.

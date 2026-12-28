- **Fixed:** new windows and frames of a preview page that showed the host's page now reach the program: a window or
  frame it makes blank, writes into (`document.write('Please wait')`) and then sends on, by `location`, a link or a
  form; a `target="_blank"` link or form whose handler changes the address (`onclick="this.href = …"`, `action` in
  `onsubmit`); `formaction=""`; a form or a blank frame in a shadow root; two forms sent to one path at once.

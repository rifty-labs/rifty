// Ends with its connection open.
const socket = new WebSocket(`ws://localhost:${process.argv[2]}/leaves`);
socket.onopen = () => socket.send('last');
socket.onmessage = () => process.exit(3);

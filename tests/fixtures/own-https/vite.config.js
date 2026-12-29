import basicSsl from '@vitejs/plugin-basic-ssl';
export default { plugins: [basicSsl()], server: { port: 5199, strictPort: true } };

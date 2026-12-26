module.exports = {
  testMatch: ['**/*.test.{js,ts,cjs}'],
  transform: {
    '\\.js$': [
      'babel-jest',
      { presets: [['@babel/preset-env', { targets: { node: 'current' } }]] },
    ],
    '\\.ts$': 'ts-jest',
  },
};

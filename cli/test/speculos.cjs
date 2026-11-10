const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

registerHooks({
    resolve: (specifier, context, next) =>
        specifier === '@ledgerhq/hw-transport-node-hid-noevents'
            ? { url: pathToFileURL(__filename).href, format: 'commonjs', shortCircuit: true }
            : next(specifier, context),
});

const device = {
    async send(cla, ins, p1, p2, data) {
        const apdu = Buffer.concat([Buffer.from([cla, ins, p1, p2, data.length]), data]);
        const response = await fetch(`${process.env.KYQ_SPECULOS_URL}/apdu`, {
            method: 'POST',
            body: JSON.stringify({ data: apdu.toString('hex') }),
        });
        const out = Buffer.from((await response.json()).data, 'hex');
        const statusCode = out.readUInt16BE(out.length - 2);
        if (statusCode !== 0x9000)
            throw Object.assign(new Error(`Ledger status 0x${statusCode.toString(16)}`), { statusCode });
        return out;
    },
};

module.exports = { default: { create: () => Promise.resolve(device) } };

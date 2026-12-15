import { randomId } from '@copy-pasta/protocol'
import { verifyRegistrationResponse } from '@simplewebauthn/server'

console.log(randomId().length, typeof verifyRegistrationResponse)

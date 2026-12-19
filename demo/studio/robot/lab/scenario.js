import {generate,plan} from './world.js';
const board=generate(1);
export default {version:1,board,program:plan(board,'steps')};

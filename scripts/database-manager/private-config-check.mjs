import {assertOwnerPrivateDestination,assertOwnerPrivateFile,createOwnerPrivateFolder} from './owner-private-storage.mjs';
try{
    if(process.argv[2]==='new')await assertOwnerPrivateDestination(process.argv[3]);
    else if(process.argv[2]==='folder')await createOwnerPrivateFolder(process.argv[3]);
    else if(process.argv[2]==='existing')await assertOwnerPrivateFile(process.argv[3]);
    else throw Error('invalid operation');
    console.log('PRIVATE_OK');
}catch{console.error('Private configuration destination cannot be verified.');process.exitCode=1;}

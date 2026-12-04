# One-time: adds the qvault-deploy public key to root on the VPS. Asks for the root password once.
$pub = Get-Content "$HOME\.ssh\qvault_deploy.pub" -Raw
ssh -o StrictHostKeyChecking=accept-new root@202.155.16.206 "sed -i /qvault-deploy/d ~/.ssh/authorized_keys; echo '$($pub.Trim())' >> ~/.ssh/authorized_keys; chmod 600 ~/.ssh/authorized_keys; echo KEY-OK"

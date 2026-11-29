"""No-network regression checks for reviewed deployment identity and paused cutover."""
import copy
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import MagicMock
sys.path.insert(0,str(Path(__file__).parents[2]/'scripts'))
import validate_release as gate
import verify_deployment as deployment
import check_deployment_pause as pause


class DeploymentTests(unittest.TestCase):
    def config(self, target='staging'):
        root=Path(__file__).parents[2]
        adult=json.loads((root/'wrangler.jsonc').read_text())
        viewer=json.loads((root/'wrangler.viewer.jsonc').read_text())
        origins={'ADULT_ORIGIN':'https://adult.example.com','VIEWER_ORIGIN':'https://viewer.example.com'}
        for role,config in (('adult',adult),('viewer',viewer)):
            config.pop('dev',None)
            config['name']=f'synthetic-{role}-{target}'
            config['account_id']='1'*32
            config['vars']={'APP_MODE':target,**origins}
            config['routes']=[{'pattern':f'{role}.example.com','custom_domain':True}]
        adult['vars']['LIVE_SALES_ENABLED']='false'
        adult['d1_databases'][0].update(database_name='synthetic-'+target,database_id='11111111-1111-1111-1111-111111111111')
        adult['r2_buckets'][0]['bucket_name']='synthetic-'+target
        adult['workflows'][0]['name']='synthetic-'+target
        viewer['services'][0]['service']=adult['name']
        return adult,viewer

    def test_exact_isolated_config_and_review_binding_pass(self):
        for target in ('staging','production'):
            adult,viewer=self.config(target)
            self.assertEqual(gate.validate_staging_config(adult,viewer,target),[])
            evidence={'configurationDigests':{'adult':gate.config_digest(adult),'viewer':gate.config_digest(viewer)}}
            self.assertEqual(gate.validate_configuration_binding(evidence,adult,viewer),[])
            adult['d1_databases'][0]['database_id']='22222222-2222-2222-2222-222222222222'
            self.assertTrue(gate.validate_configuration_binding(evidence,adult,viewer))

    def test_wrong_routes_extra_authority_and_unpaused_cutover_fail(self):
        for change in ('route','viewer_database','live','missing_live','secret_in_vars','asset_directory','custom_build'):
            adult,viewer=self.config()
            if change=='route': viewer['routes'][0]['pattern']='unrelated.example.com'
            if change=='viewer_database': viewer['d1_databases']=adult['d1_databases']
            if change=='live': adult['vars']['LIVE_SALES_ENABLED']='true'
            if change=='missing_live': del adult['vars']['LIVE_SALES_ENABLED']
            if change=='secret_in_vars': adult['vars']['STRIPE_SECRET_KEY']='synthetic-invalid'
            if change=='asset_directory': adult['assets']['directory']='/'
            if change=='custom_build': adult['build']={'command':'unsupported'}
            with self.subTest(change=change): self.assertTrue(gate.validate_staging_config(adult,viewer))

    def test_bad_nested_configuration_types_fail_closed(self):
        for key,value in (('vars',None),('observability',[]),('d1_databases',{}),('r2_buckets',None),('workflows',[])):
            adult,viewer=self.config(); adult[key]=value
            with self.subTest(key=key): self.assertTrue(gate.validate_staging_config(adult,viewer))
        for origin in ('https://localhost','https://127.0.0.1','https://adult.example.com:443','https://adult.example.com/','http://adult.example.com'):
            self.assertFalse(gate.valid_origin(origin))

    def test_existing_production_must_be_paused_before_any_migration(self):
        config,_=self.config('production')
        for state in (0,None):
            reader=MagicMock(side_effect=[[{'name':'orders'},{'name':'admission_control'}],[] if state is None else [{'sales_paused':state}]])
            with self.assertRaises(ValueError):pause.check_pause(config,reader)
        reader=MagicMock(side_effect=[[{'name':'orders'},{'name':'admission_control'}],[{'sales_paused':1}]])
        pause.check_pause(config,reader)
        pause.check_pause(config,MagicMock(return_value=[]))
        with self.assertRaises(ValueError):pause.check_pause(config,MagicMock(return_value=[{'name':'orders'}]))

    def test_anonymous_post_deploy_probe_requires_both_hosts_closed_sales_and_gateway(self):
        adult,_=self.config()
        def response(status,body):
            result=MagicMock();result.__enter__.return_value=result;result.status=status;result.read.return_value=json.dumps(body).encode();return result
        valid=[response(200,{'status':'ok','service':'adult-api'}),response(200,{'status':'ok','service':'viewer'}),
               response(200,{'salesEnabled':False}),response(401,{'error':'invitation_required'})]
        opener=MagicMock();opener.open.side_effect=valid
        deployment.check_deployment(adult,opener)
        self.assertEqual(opener.open.call_count,4)
        self.assertFalse(any('Authorization' in call.args[0].headers for call in opener.open.call_args_list))
        for index,bad in ((1,response(200,{'status':'ok','service':'wrong'})),(2,response(200,{'salesEnabled':True})),(3,response(503,{'error':'binding_unavailable'}))):
            candidate=valid[:];candidate[index]=bad;opener.open.side_effect=candidate
            with self.subTest(index=index),self.assertRaises(ValueError):deployment.check_deployment(adult,opener)
        del adult['vars']['LIVE_SALES_ENABLED']
        with self.assertRaises(ValueError):deployment.check_deployment(adult,opener)


if __name__=='__main__': unittest.main()
